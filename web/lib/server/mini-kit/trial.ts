import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Frame, type Page } from "playwright-core";
import { CAGE_HEADERS } from "@/lib/cage-headers.mjs";
import { executable } from "../browser";
import { codeOf, FIRST } from "./page";

// L'essai d'une mini-app avant de la donner : on l'ouvre pour de vrai, dans la même cage que chez la personne, on touche à
// tout, et on note ce qui casse. Le code vient d'un modèle, donc il est hostile : navigateur à part, jeté après, sans
// Internet (hors ligne, et un proxy qui ne mène nulle part), et jamais l'adresse d'Open-Pokko.

// `errors` : l'app ne marche pas. `faults` : elle marche, mais se voit mal. `still` : son premier écran, dessiné. `seen` : ce qu'on
// y lit, écran après écran, pour que le modèle relise ce que son code donne vraiment.
export type Trial = { errors: string[]; faults: string[]; still: string; seen?: string };

const HOME = "http://cage.invalid/";
const HOST = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style><script>
window.values = {};
window.start = (app) => {
  document.querySelector("iframe")?.remove();
  window.left = false;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  onmessage = (event) => {
    if (event.source !== frame.contentWindow || event.data !== "ready") return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (data === "leaving") window.left = true;
      for (const [key, value] of Object.entries(data?.save ?? {})) value === null ? delete window.values[key] : (window.values[key] = value);
    };
    frame.contentWindow.postMessage({ ...app, data: window.values }, "*", [port2]);
  };
  frame.src = "/mini-app.html";
  document.body.append(frame);
};
</script><body>`;

// Au bout de SOFT_MS on arrête de toucher, sans rien conclure ; au bout de TOTAL_MS, c'est l'app qui est bloquée.
const SOFT_MS = 20_000;
const TOTAL_MS = 45_000;
const MAX_TAPS = 14;

// ── Dans l'app ──
// Ce qui se voit mal : trop large, ou une valeur qui n'aurait jamais dû être lue.
const look = () => {
  const faults: string[] = [];
  const said = (el: Element) => `« ${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50)} »`;
  if (document.documentElement.scrollWidth > innerWidth + 1) {
    const wide = [...document.querySelectorAll("#root *")].filter((el) => el.getBoundingClientRect().right > innerWidth + 1).pop();
    faults.push(`L'écran dépasse en largeur${wide ? ` : ${said(wide)}` : ""}.`);
  }
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (node.parentElement!.closest("script, style")) continue;
    const odd = /\bundefined\b|\bNaN\b|\[object \w+\]|Invalid Date|\bInfinity\b/.exec(node.textContent ?? "");
    if (odd) faults.push(`On lit « ${odd[0]} » à l'écran, dans ${said(node.parentElement!)}.`);
  }
  return [...new Set(faults)].slice(0, 5);
};
// Ce qui se lit : le panneau ouvert, sinon l'écran.
const words = () => ([...document.querySelectorAll<HTMLElement>("dialog[open]")].pop() ?? document.getElementById("root")!).innerText.replace(/\s*\n\s*/g, " | ").slice(0, 420);
const press = (i: number) => document.querySelectorAll<HTMLElement>(".tabs button")[i]?.click();
// Ce qu'on peut toucher, avec de quoi ne pas toucher deux fois la même chose.
const targets = () => {
  const box = [...document.querySelectorAll("dialog[open]")].pop() ?? document.getElementById("root")!;
  return [...box.querySelectorAll("button:not(:disabled)")].filter((b) => !b.closest(".tabs, .toast, .head") && b.checkVisibility()).map((b, i) => {
    b.setAttribute("data-try", String(i));
    return `${b.className.replace(/ on\b/, "")}|${(b.getAttribute("aria-label") ?? b.textContent ?? "").trim().slice(0, 40)}`;
  });
};
// Referme le panneau du dessus, s'il y en a un.
const shut = () => {
  const close = [...document.querySelectorAll<HTMLElement>("dialog[open] .head button")].pop();
  close?.click();
  return !!close;
};
// Remplit un formulaire comme une personne le ferait, puis l'envoie.
const fill = () => {
  const box = [...document.querySelectorAll("dialog[open]")].pop() ?? document.getElementById("root")!;
  const form = box.querySelector("form");
  if (!form) return false;
  for (const el of form.querySelectorAll("input, textarea, select")) {
    const input = el as HTMLInputElement;
    if (["checkbox", "range", "date", "time", "radio"].includes(input.type) || input.value) continue;
    if (el instanceof HTMLSelectElement) el.selectedIndex = Math.min(1, el.options.length - 1);
    else input.value = input.inputMode === "decimal" ? "12" : "Essai";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  (form.querySelector("button:not([type=button])") as HTMLElement | null)?.click();
  return true;
};

// Une app à la fois : un navigateur pèse lourd sur un petit serveur.
let line: Promise<unknown> = Promise.resolve();

// null : pas de navigateur ici, ou il n'a pas voulu démarrer. On s'en passe.
export function tryApp(html: string, options: { lang?: string; data?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Trial | null> {
  const turn = line.then(() => (options.signal?.aborted ? null : visit(html, options)));
  line = turn.catch(() => {});
  return turn;
}

export async function visit(html: string, { lang = "fr", data, signal }: { lang?: string; data?: Record<string, string>; signal?: AbortSignal }): Promise<Trial | null> {
  const found = executable();
  if (!found) return null;
  let browser: Browser;
  try {
    browser = await chromium.launch({
      executablePath: found,
      chromiumSandbox: process.env.POKKO_BROWSER_NO_SANDBOX !== "1",
      timeout: 15_000,
      // Un port où rien n'écoute : même ce qui échapperait au mode hors ligne ne sort pas.
      proxy: { server: "http://127.0.0.1:9", bypass: "<-loopback>" },
      args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
  } catch (error) {
    console.error("[mini-app] essai impossible :", error.message.split("\n")[0]);
    return null;
  }
  // Une même faute se répète à chaque écran : une fois suffit, là où elle est apparue d'abord.
  const once = () => {
    const seen = new Set<string>();
    const all: string[] = [];
    return { all, add: (place: string, text: string) => void (seen.has(text) || (seen.add(text), all.push(`${place} : ${text}`))) };
  };
  const errors = once();
  const faults = once();
  let still = "";
  const seen: string[] = [];
  let where = "Au départ";
  let late = false;
  // Une app qui boucle sans fin ne répond plus à rien : seul le fermer l'arrête.
  const stop = () => void browser.close().catch(() => {});
  const began = Date.now();
  const timer = setTimeout(() => ((late = true), stop()), TOTAL_MS);
  signal?.addEventListener("abort", stop, { once: true });
  const code = (codeOf(html) ?? "").split("\n");
  const explain = (error: Error) => {
    // La ligne dans le code du modèle, pas dans la page.
    const line = [...(error.stack ?? "").matchAll(/app\.js:(\d+):\d+/g)].map((m) => Number(m[1]) - FIRST).find((n) => n > 0 && n <= code.length);
    errors.add(where, `${error.message.slice(0, 300)}${line ? ` (ligne ${line} : ${code[line - 1].trim().slice(0, 140)})` : ""}`);
  };
  const listen = (page: Page) => {
    page.on("pageerror", explain);
    page.on("console", (message) => message.type() === "error" && message.text().startsWith("[kit] ") && errors.add(where, message.text().slice(6, 400)));
  };
  try {
    const cage = await readFile(path.join(process.cwd(), "public/mini-app.html"), "utf8");
    const open = async (scheme: "light" | "dark", width: number, kept: Record<string, string>) => {
      const context = await browser.newContext({ viewport: { width, height: 780 }, colorScheme: scheme, reducedMotion: "reduce", hasTouch: true, offline: true, serviceWorkers: "block", acceptDownloads: false, locale: lang });
      context.setDefaultTimeout(5000);
      await context.route("**/*", (route) => {
        const { href } = new URL(route.request().url());
        if (href === HOME) return route.fulfill({ contentType: "text/html", body: HOST });
        if (href === `${HOME}mini-app.html`) return route.fulfill({ contentType: "text/html", body: cage, headers: Object.fromEntries(CAGE_HEADERS.map(({ key, value }) => [key, value])) });
        return route.abort();
      });
      const page = await context.newPage();
      listen(page);
      await page.goto(HOME);
      await page.evaluate((values) => void ((window as any).values = values), kept);
      const start = async () => {
        // Sur une machine occupée, le cadre qu'on vient de fermer traîne encore un instant : ce n'est pas lui qu'on attend.
        const before = page.frames();
        await page.evaluate((app) => (window as any).start(app), { html, dark: scheme === "dark", lang });
        let frame: Frame | undefined;
        for (let i = 0; i < 50 && !frame; i++) {
          await page.waitForTimeout(40);
          frame = page.frames().find((f) => !before.includes(f) && f.url().endsWith("/mini-app.html"));
        }
        if (!frame) throw new Error("La page ne s'ouvre pas.");
        await frame.waitForFunction(() => document.readyState === "complete" && !!document.getElementById("root"));
        // Sur une machine occupée, la page peut être prête sans être encore mise en page : aucun bouton n'est visible, et on ne toucherait à rien.
        await frame.waitForFunction(() => document.body.checkVisibility(), null, { timeout: 3000 }).catch(() => {});
        await frame.waitForTimeout(120);
        return frame;
      };
      return { page, start, close: () => context.close() };
    };

    const own = !!data;
    const { page, start, close } = await open("light", 390, data ?? {});
    let frame = await start();
    const check = async () => {
      for (const fault of await frame.evaluate(look)) faults.add(where, fault);
      if (own) return;
      const said = `${where} : ${await frame.evaluate(words)}`;
      if (seen.length < 16 && !seen.includes(said)) seen.push(said);
    };
    const tabs = await frame.locator(".tabs button").count();
    const visitTab = async (i: number) => {
      if (tabs) await frame.evaluate(press, i);
      where = tabs ? `Écran « ${(await frame.locator(".tabs button").nth(i).innerText()).trim()} »` : "Écran";
    };
    if (!(await frame.evaluate(() => document.querySelector("#root > .stack")?.childElementCount))) errors.add(where, "l'écran est vide : app() n'est pas appelé, ou show() ne renvoie rien.");
    else if (await frame.evaluate(() => [...document.querySelector("#root > .stack")!.children].every((el) => el.matches(".btn, form, h2")))) faults.add(where, "le premier écran est presque vide. Ajoute un hero et de quoi voir où on en est.");
    still = await frame.evaluate(() => document.getElementById("root")!.innerHTML);
    for (let i = 0; i < Math.max(1, tabs); i++) {
      await visitTab(i);
      await check();
    }
    // Avec les vraies données de quelqu'un, on regarde sans toucher.
    if (!own) {
      for (let i = 0; i < Math.max(1, tabs); i++) {
        await visitTab(i);
        const done = new Set<string>();
        for (let taps = 0; taps < MAX_TAPS; taps++) {
          if (errors.all.length > 5 || Date.now() - began > SOFT_MS) break;
          const names = await frame.evaluate(targets);
          const next = names.findIndex((name) => !done.has(name));
          const name = names[next];
          const screen = where;
          if (next < 0) {
            // Plus rien de neuf ici : on referme le panneau ouvert, ou on passe à l'écran suivant.
            if (!(await frame.evaluate(shut))) break;
            continue;
          }
          done.add(name);
          where = `${screen}, après un clic sur « ${name.split("|")[1]} »`;
          await frame.evaluate((n) => (document.querySelector(`[data-try="${n}"]`) as HTMLElement | null)?.click(), next);
          await frame.waitForTimeout(40);
          if (await frame.evaluate(fill)) await frame.waitForTimeout(60);
          await check();
          where = screen;
          // Un clic a pu changer d'écran.
          if (tabs && !(await frame.locator("dialog[open]").count())) await frame.evaluate(press, i);
        }
        for (let n = 0; n < 4 && (await frame.evaluate(shut)); n++);
      }
      // Fermée puis rouverte, avec ce qui vient d'y être écrit.
      where = "Rouverte avec ses données";
      await frame.waitForTimeout(150);
      frame = await start();
      for (let i = 0; i < Math.max(1, tabs); i++) {
        if (tabs) await frame.evaluate(press, i);
        await check();
      }
    }
    const values = await page.evaluate(() => (window as any).values as Record<string, string>);
    await close();
    if (!errors.all.length) {
      where = "Petit téléphone, thème sombre";
      const small = await open("dark", 320, values);
      frame = await small.start();
      for (let i = 0; i < Math.max(1, tabs); i++) {
        if (tabs) await frame.evaluate(press, i);
        await check();
      }
      await small.close();
    }
  } catch (error) {
    if (signal?.aborted) return null;
    if (late || /Timeout|timeout/.test(error.message)) errors.add(where, "l'app ne répond plus. Cherche une boucle sans fin.");
    else errors.add(where, String(error.message).split("\n")[0].slice(0, 200));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    await browser.close().catch(() => {});
  }
  // Une balise par ligne : qui relit la page la lit.
  return { errors: errors.all.slice(0, 6), faults: faults.all.slice(0, 6), still: still.length < 40_000 ? still.replace(/></g, ">\n<") : "", seen: seen.join("\n").slice(0, 5000) };
}
