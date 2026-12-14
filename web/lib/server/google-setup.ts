import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FORBIDDEN, nextGesture } from "./autopilot";
import { googleSignIn, needsGoogleSignIn, pick } from "./computer";
import { getSetting, setSetting } from "./db";
import { send } from "./devices";
import { AUTH_URL, exchange, GOOGLE } from "./google";
import { say } from "./lang";
import { addOAuthConnector } from "./mcp";
import { dataDir, decrypt, encrypt } from "./secret";
import { ELEMENT } from "./web-memory";

// Le Pok configure Google tout seul dans le navigateur : il crée un projet, active l'API, crée
// l'« application » OAuth, puis demande l'autorisation. L'utilisateur ne fait que se connecter et
// cliquer « Autoriser ». À chaque étape le script enchaîne les gestes qu'il connaît ; si la console
// de Google a changé, le modèle du Pok prend le relais ; en dernier recours une bulle dans la page
// dit quoi faire. Tout est noté dans data/google-setup.log.

const CONSOLE = "https://console.cloud.google.com";
// Personne n'écoute là : on lit le code directement dans la barre d'adresse du navigateur.
const REDIRECT = "http://127.0.0.1:53682/pokko";
const TOTAL_MS = 13 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type App = { clientId: string; clientSecret: string; project: string };
// Un geste connu : cliquer ou remplir l'élément d'une sorte donnée, désigné par son nom.
type Move = { kind: string; name: RegExp; type?: "app" | "email"; enter?: boolean };
type Step = {
  id: string;
  url: (project: string) => string;
  goal: string;
  moves: Move[];
  done: (page: any, email: string) => boolean;
  // Au bout de ce temps on abandonne l'étape sans tout arrêter : il y a un plan B.
  patience?: number;
};

const click = (kind: string, name: RegExp): Move => ({ kind, name });
const write = (name: RegExp, type: "app" | "email" = "app"): Move => ({ kind: "champ", name, type });
const has = (page: any, label: string) => (page.elements ?? []).some((e: string) => e.toLowerCase().includes(`« ${label.toLowerCase()} »`));

const PROJECT: Step = {
  id: "project",
  url: () => `${CONSOLE}/projectcreate?hl=en`,
  goal: "Créer un projet Google Cloud nommé « Open-Pokko » (accepter les conditions si on les demande).",
  moves: [click("case", /terms of service|i agree/i), click("bouton", /^agree and continue$/i), write(/^project name/i), click("bouton", /^create$/i)],
  done: (page) => /[?&]project=/.test(page.address) && !page.address.includes("/projectcreate"),
};
const enable = (api: string): Step => ({
  id: "api",
  url: (project) => `${CONSOLE}/apis/library/${api}?hl=en&project=${project}`,
  goal: "Activer cette API (bouton « Enable »).",
  moves: [click("bouton", /^enable$/i)],
  done: (page) => page.address.includes("/apis/api/") || has(page, "Manage") || /API Enabled/i.test(page.text),
});
const CONSENT: Step = {
  id: "consent",
  url: (project) => `${CONSOLE}/auth/overview?hl=en&project=${project}`,
  goal: "Configurer l'écran de consentement OAuth : Get started, nom de l'application « Open-Pokko », e-mail d'assistance (celui de l'utilisateur), audience « External », e-mail de contact (le même), accepter la politique, Create.",
  moves: [
    click("bouton", /^get started$/i),
    write(/^app name/i),
    click("liste", /user support email/i),
    click("choix", /@/),
    click("bouton", /^next$/i),
    click("choix", /^external/i),
    click("bouton", /^next$/i),
    write(/email address|contact information/i, "email"),
    click("bouton", /^next$/i),
    click("case", /i agree|user data policy/i),
    click("bouton", /^continue$/i),
    click("bouton", /^create$/i),
  ],
  done: (page) => /OAuth configuration created|Create OAuth client/i.test(page.text),
};
const PUBLISH: Step = {
  id: "publish",
  url: (project) => `${CONSOLE}/auth/audience?hl=en&project=${project}`,
  goal: "Publier l'application (« Publish app » puis « Confirm ») pour qu'elle passe « In production ».",
  moves: [click("bouton", /^publish app$/i), click("bouton", /^confirm$/i)],
  // Seulement sur la page de l'audience : ailleurs, ces mots ne prouvent rien.
  done: (page) => page.address.includes("/auth/audience") && /In production/i.test(page.text) && !has(page, "Publish app"),
  patience: 45_000,
};
// Plan B quand Google ne veut pas publier : l'utilisateur devient testeur de sa propre appli.
const TESTER: Step = {
  id: "tester",
  url: (project) => `${CONSOLE}/auth/audience?hl=en&project=${project}`,
  goal: "Ajouter l'adresse e-mail de l'utilisateur dans « Test users » (bouton « Add users », saisir l'adresse, « Save »).",
  moves: [click("bouton", /^add users$/i), { ...write(/text field for emails|email/i, "email"), enter: true }, click("bouton", /^save$/i)],
  done: (page, email) => page.address.includes("/auth/audience") && !!email && page.text.includes(email) && !has(page, "Save"),
};
const CLIENT: Step = {
  id: "client",
  url: (project) => `${CONSOLE}/auth/clients/create?hl=en&project=${project}`,
  goal: "Créer un client OAuth de type « Desktop app » nommé « Open-Pokko », et laisser affichés son Client ID et son Client secret.",
  moves: [click("liste", /application type/i), click("choix", /^desktop app$/i), write(/^name/i), click("bouton", /^create$/i)],
  done: () => false,
};

const CLIENT_ID = /\b\d+-[a-z0-9]+\.apps\.googleusercontent\.com\b/;
const CLIENT_SECRET = /\bGOCSPX-[\w-]{20,}/;

const saved = (userId: number): App | null => {
  const value = getSetting(`google_app_${userId}`, null);
  return value ? JSON.parse(decrypt(value)) : null;
};

export async function connectGoogle(userId: number, config: any, serviceId: string) {
  const service = GOOGLE[serviceId];
  const computer = pick(userId, config, undefined, "web");
  const end = Date.now() + TOTAL_MS;
  const job = async (kind: string, args: any = {}, timeout = 60_000) => {
    const result = await send(computer.id, { kind, args, approved: true, by: config.name }, timeout);
    if (result.error) throw new Error(result.error);
    return result;
  };
  // Pendant un changement de page, une lecture peut échouer : on réessaie.
  const read = async (find = "") => {
    try {
      return await job("web_read", { quiet: true, find }, 20_000);
    } catch (error) {
      if (/fermé|connecté|désactivé|pause/.test(error.message)) throw error;
      return null;
    }
  };
  // La bulle affichée dans la page parle la langue de la personne.
  const act = (kind: string, args: any) => job(kind, kind === "web_say" ? { ...args, title: say(userId, args.title), text: say(userId, args.text) } : args).catch(() => null);

  let signIns = 0;
  // La fenêtre de connexion, puis retour là où on en était.
  async function signIn(url: string) {
    if (signIns++ >= 2) throw new Error("La connexion à Google n’a pas été faite. Redemande-moi quand tu es prêt.");
    await googleSignIn(computer.id, config.name, url);
    await job("web_open", { url });
  }

  let app = saved(userId);
  let project = app?.project ?? "";
  const found: { id?: string; secret?: string } = {};

  // Ce qui s'est passé, pour comprendre où ça coince quand Google change ses pages.
  const journal = path.join(dataDir(), "google-setup.log");
  writeFileSync(journal, "", { mode: 0o600 });
  const note = (line: string) => appendFileSync(journal, `${new Date().toLocaleTimeString("fr-FR")} ${line.replace(/GOCSPX-[\w-]+/g, "GOCSPX-…")}\n`);
  let email = "";

  // Fait un geste sur un élément. `from` : le script ou le modèle.
  async function gesture(element: RegExpMatchArray, text: string | undefined, from: string, history: string[], submit = false) {
    const [, ref, kind, name] = element;
    if (FORBIDDEN.test(name)) return false;
    const done = text === undefined ? await act("web_click", { ref: Number(ref) }) : await act("web_type", { ref: Number(ref), text, submit });
    const what = text === undefined ? `clic sur ${kind} « ${name} »` : `écrit « ${text} » dans « ${name} »`;
    note(`  ${from} : ${what}${done ? "" : " (raté)"}`);
    if (done) history.push(what);
    return !!done;
  }

  // Mène une étape jusqu'à ce qu'elle soit faite. Faux si on a renoncé (étape avec un plan B).
  async function walk(step: Step, number: string): Promise<boolean> {
    note(`ÉTAPE ${step.id}`);
    const started = Date.now();
    const finished = (how: string) => (note(`  ${how}`), true);
    await job("web_open", { url: step.url(project) });
    await job("web_show");
    const todo = [...step.moves];
    const history: string[] = [];
    let idle = 0;
    let asked = 0;
    let dumped = "";
    while (Date.now() < end) {
      if (step.patience && Date.now() - started > step.patience) {
        note("  pas réussi, on passe au plan B");
        return false;
      }
      await sleep(2000);
      const page = await read();
      if (!page) continue;
      page.address ||= page.url;
      project = page.address.match(/[?&]project=([a-z0-9-]+)/i)?.[1] ?? project;
      if (step.id === "client") {
        const all = (page.values ?? []).join(" ");
        found.id = all.match(CLIENT_ID)?.[0] ?? found.id;
        found.secret = all.match(CLIENT_SECRET)?.[0] ?? found.secret;
        if (found.id && found.secret) return finished("identifiants récupérés");
      }
      if (needsGoogleSignIn(page)) {
        note("  connexion demandée");
        await signIn(step.url(project));
        continue;
      }
      // Une confirmation en cours de route (mot de passe, code) : on attend l'utilisateur.
      if (page.login) continue;
      // Parti ailleurs (un lien d'aide) : on revient.
      if (!page.address.startsWith(`${CONSOLE}/`)) {
        note(`  hors de la console (${page.address.slice(0, 80)}), retour`);
        await job("web_open", { url: step.url(project) });
        continue;
      }
      if (page.next === step.id || step.done(page, email)) return finished("fait");

      const elements = (page.elements ?? []).map((e: string) => e.match(ELEMENT)).filter(Boolean);
      let acted = false;
      // Le premier geste connu dont l'élément est à l'écran.
      for (const [i, move] of todo.entries()) {
        const element = elements.find((m: RegExpMatchArray) => m[2] === move.kind && move.name.test(m[3]));
        const text = move.type === "app" ? "Open-Pokko" : move.type === "email" ? email : undefined;
        if (!element || text === "") continue;
        email ||= element[3].match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] ?? "";
        if (await gesture(element, text, "script", history, move.enter)) {
          todo.splice(i, 1);
          acted = true;
        }
        break;
      }
      idle = acted ? 0 : idle + 1;
      // Plus rien de connu à faire : le modèle regarde la page.
      if (idle >= 3 && asked < 15) {
        idle = 0;
        asked++;
        const state = (page.elements ?? []).join("\n");
        if (state !== dumped) note(`  page : ${page.address}\n  texte : ${String(page.text).slice(0, 700).replace(/\n/g, " / ")}\n${(dumped = state)}`);
        const choice = await nextGesture(config, step.goal, page, history);
        note(`  le modèle propose : ${JSON.stringify(choice)}`);
        const element = elements.find((m: RegExpMatchArray) => Number(m[1]) === choice?.ref);
        if (element && choice.action !== "wait") await gesture(element, choice.action === "type" ? String(choice.text ?? "").slice(0, 100) : undefined, "modèle", history);
      }
      await act("web_say", {
        step: step.id,
        title: `Open-Pokko s’en occupe · étape ${number}`,
        text: asked >= 4 ? `Je bute sur cette page. Si tu veux m’aider : ${step.goal}` : "Je clique tout seul, tu n’as rien à faire.",
      });
    }
    note("  abandon : trop long");
    throw new Error("Je n’ai pas réussi à finir la configuration. Le détail est dans data/google-setup.log.");
  }

  // L'appli doit nous laisser entrer : publiée, ou sinon avec l'utilisateur parmi ses testeurs.
  const openAccess = async (number: string) => {
    if (!(await walk(PUBLISH, number))) await walk(TESTER, number);
  };
  const steps = app ? [enable(service.api)] : [PROJECT, enable(service.api), CONSENT, PUBLISH, CLIENT];
  for (const [i, step] of steps.entries()) {
    const number = `${i + 1} sur ${steps.length + 1}`;
    if (step === PUBLISH) await openAccess(number);
    else await walk(step, number);
  }
  if (!app) {
    app = { clientId: found.id, clientSecret: found.secret, project };
    // Gardée pour les prochains services Google : plus qu'à activer l'API et autoriser.
    setSetting(`google_app_${userId}`, encrypt(JSON.stringify(app)));
  }

  // L'autorisation, que seul l'utilisateur peut donner.
  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: service.scope,
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const authorize = `${AUTH_URL}?${query}`;
  await job("web_open", { url: authorize }).catch(() => {});
  await job("web_show").catch(() => {});
  let repaired = false;
  while (Date.now() < end) {
    await sleep(1500);
    const page = await read();
    if (!page) continue;
    const address = new URL(page.address || page.url);
    if (address.href.startsWith(REDIRECT) && address.searchParams.get("state") === state) {
      const code = address.searchParams.get("code");
      if (!code) throw new Error("Autorisation refusée.");
      const token = await exchange({ grant_type: "authorization_code", code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: REDIRECT, code_verifier: verifier });
      if (!token.refresh_token) throw new Error("Google n’a pas donné d’accès durable. Recommence.");
      addOAuthConnector(userId, serviceId, service, {
        transport: "oauth",
        service: serviceId,
        scope: service.scope,
        clientId: app.clientId,
        clientSecret: app.clientSecret,
        refreshToken: token.refresh_token,
        accessToken: token.access_token,
        expires: Date.now() + token.expires_in * 1000,
      });
      return `${service.name} est branché. Ses outils sont disponibles à partir du prochain message.`;
    }
    // « Accès bloqué » : l'appli est restée en test sans l'utilisateur. On répare et on revient.
    if (address.pathname.includes("/oauth/error") || /access_denied|Accès bloqué|Access blocked/i.test(page.text)) {
      if (repaired) throw new Error("Google bloque toujours l’accès. Le détail est dans data/google-setup.log.");
      repaired = true;
      email = page.text.match(/[\w.+-]+@[\w-]+\.[\w.]+\w/)?.[0] ?? email;
      note("accès bloqué par Google, je répare");
      await openAccess("presque fini");
      await job("web_open", { url: authorize }).catch(() => {});
      continue;
    }
    if (needsGoogleSignIn(page)) await signIn(authorize);
    else if (!page.login) await act("web_say", { step: "consent-user", title: "Dernière étape : à toi", text: "Choisis ton compte et clique « Autoriser ». Si Google dit que l’appli n’est pas vérifiée, c’est la tienne : « Advanced » puis « Go to Open-Pokko »." });
  }
  throw new Error("Je n’ai pas reçu ton autorisation. Redemande-moi quand tu es prêt.");
}
