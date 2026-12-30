import { execFile } from "node:child_process";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { promisify } from "node:util";
import { Agent, fetch as undiciFetch, ProxyAgent } from "undici";

// Tailscale : le réseau privé qui relie Open-Pokko aux machines de l'utilisateur.
// Avec Docker, un conteneur à part (voir docker-compose.yml) est un appareil du réseau, révocable dans Tailscale :
// on lui parle par son socket, et on passe par son proxy. Sans lui, on se contente du Tailscale de la machine,
// en lecture seule : on ne touche jamais à ses réglages.

const socket = () => process.env.POKKO_TAILSCALE_SOCKET || "/var/run/tailscale/tailscaled.sock";
const proxy = () => process.env.POKKO_TAILSCALE_PROXY || "";

export type Machine = { name: string; dns: string; ip: string; os: string; online: boolean; ssh: boolean };
export type Tailnet = { state: "absent" | "off" | "login" | "approval" | "on"; managed: boolean; authUrl: string; network: string; machines: Machine[] };

function local(method: string, route: string, body?: unknown, timeout = 8000): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { socketPath: socket(), method, path: `/localapi/v0/${route}`, headers: { Host: "local-tailscaled.sock", "Content-Type": "application/json" }, timeout },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          if ((response.statusCode ?? 500) >= 400) return reject(new Error(`Tailscale : ${text.trim().slice(0, 200) || response.statusCode}`));
          try {
            resolve(text ? JSON.parse(text) : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("Tailscale ne répond pas.")));
    request.on("error", reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

// Sous Windows, le service de Tailscale veut savoir quel compte l'appelle, ce que Node ne sait pas lui dire : il refuse.
// Son programme donne le même état. Gardé quelques secondes : le lancer prend du temps, et chaque requête vers une machine le demande.
let seen: { at: number; status: Promise<any> } | undefined;
function status(): Promise<any> {
  if (process.platform !== "win32" || process.env.POKKO_TAILSCALE_SOCKET) return local("GET", "status");
  if (!seen || Date.now() - seen.at > 5000) {
    const asked = promisify(execFile)("tailscale", ["status", "--json"], { windowsHide: true, timeout: 8000, maxBuffer: 64 * 1024 ** 2 });
    seen = { at: Date.now(), status: asked.then(({ stdout }) => JSON.parse(stdout)) };
  }
  return seen.status;
}

const STATES: Record<string, Tailnet["state"]> = { Running: "on", NeedsLogin: "login", NeedsMachineAuth: "approval" };

export function readStatus(status: any, managed: boolean): Tailnet {
  const machines = Object.values<any>(status.Peer ?? {})
    .filter((p) => p.TailscaleIPs?.length && !p.ShareeNode)
    .map((p) => {
      const dns = String(p.DNSName ?? "").replace(/\.$/, "");
      return { name: dns.split(".")[0] || p.HostName, dns, ip: p.TailscaleIPs[0], os: String(p.OS ?? ""), online: !!p.Online, ssh: !!p.sshHostKeys?.length };
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return { state: STATES[status.BackendState] ?? "off", managed, authUrl: String(status.AuthURL ?? ""), network: String(status.CurrentTailnet?.Name ?? ""), machines };
}

export async function tailnet(): Promise<Tailnet> {
  const managed = !!proxy();
  try {
    return readStatus(await status(), managed);
  } catch {}
  return { state: "absent", managed, authUrl: "", network: "", machines: [] };
}

// Réservé à notre propre appareil : jamais le Tailscale de la machine.
const ours = () => {
  if (!proxy()) throw new Error("Ce Tailscale est celui de la machine : règle-le depuis la machine.");
};

// Demande à entrer dans le réseau : Tailscale donne une adresse où l'utilisateur se connecte lui-même.
export async function joinTailnet(): Promise<Tailnet> {
  ours();
  // ShieldsUp : on sort vers les machines, rien n'entre (sauf l'adresse sécurisée, voir openSecure).
  await local("PATCH", "prefs", { WantRunning: true, WantRunningSet: true, ShieldsUp: true, ShieldsUpSet: true, Hostname: "pokko", HostnameSet: true });
  let now = await tailnet();
  if (now.state === "login" && !now.authUrl) await local("POST", "login-interactive");
  for (let i = 0; i < 20 && now.state !== "on" && !now.authUrl; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    now = await tailnet();
  }
  return now;
}

export async function leaveTailnet() {
  ours();
  await local("PATCH", "prefs", { ShieldsUp: true, ShieldsUpSet: true });
  await local("POST", "serve-config", {});
  await local("POST", "logout");
}

// ── Les adresses que Tailscale ouvre ──
// L'adresse sécurisée, https://pokko.<réseau>.ts.net, pour ouvrir Open-Pokko depuis un téléphone : seulement dans le réseau privé.
// L'adresse publique, sur le port 8443, par Funnel : seulement les liens de partage des mini-apps, pour quelqu'un qui n'a ni compte
// ni Tailscale. Tailscale n'y laisse passer que les chemins de SHARED (il refuse lui-même les « .. ») ; le reste n'existe pas.
// Les deux vivent dans la même configuration : on la réécrit en entier, en gardant ce qui était déjà ouvert.

// Le service « pokko » de docker-compose.yml, vu du conteneur Tailscale.
const APP = "http://pokko:3000";
const PUBLIC_PORT = 8443;
// La page d'un lien, ses données, la cage où l'app tourne, et le code de la page.
const SHARED = ["/s/", "/api/shared/", "/mini-app.html", "/_next/static/"];
const dnsName = (status: any) => String(status?.Self?.DNSName ?? "").replace(/\.$/, "");

async function current() {
  const [status, config, prefs] = await Promise.all([local("GET", "status"), local("GET", "serve-config"), local("GET", "prefs")]);
  const name = dnsName(status);
  const running = status.BackendState === "Running" && !!name;
  return {
    status,
    name,
    secure: running && !prefs.ShieldsUp && !!config?.Web?.[`${name}:443`],
    shared: running && !prefs.ShieldsUp && !!config?.AllowFunnel?.[`${name}:${PUBLIC_PORT}`],
  };
}

export async function secureAddress(): Promise<string> {
  if (!proxy()) return "";
  try {
    const now = await current();
    return now.secure ? `https://${now.name}` : "";
  } catch {
    return "";
  }
}

// L'adresse des liens de partage : POKKO_SHARE_URL si l'instance est déjà sur Internet, sinon celle de Funnel si elle est ouverte.
// Pas POKKO_PUBLIC_URL : elle sert aux aperçus des liens, et c'est souvent l'adresse privée de Tailscale.
const shareUrl = () => (process.env.POKKO_SHARE_URL ?? "").replace(/\/+$/, "");

export async function publicAddress(): Promise<string> {
  if (shareUrl()) return shareUrl();
  if (!proxy()) return "";
  try {
    const now = await current();
    return now.shared ? `https://${now.name}:${PUBLIC_PORT}` : "";
  } catch {
    return "";
  }
}

// Écrit la configuration voulue. Le certificat d'abord (la première fois, jusqu'à une minute) : s'il échoue, rien ne s'est ouvert.
async function write(name: string, status: any, want: { secure: boolean; shared: boolean }) {
  if (!want.secure && !want.shared) {
    // On referme d'abord, on range ensuite.
    await local("PATCH", "prefs", { ShieldsUp: true, ShieldsUpSet: true });
    await local("POST", "serve-config", {});
    return;
  }
  if (!status.CertDomains?.includes(name)) throw new Error("Le HTTPS est coupé dans ton Tailscale. Active « HTTPS Certificates » ici, puis réessaie : https://login.tailscale.com/admin/dns");
  await local("GET", `cert/${name}?type=crt`, undefined, 120_000);
  // Ouvrir l'appareil ouvre tous ses ports : celui de notre proxy mènerait au réseau interne. On le bouche avant.
  const inside = new URL(proxy()).port || "80";
  const TCP: any = { [inside]: { TCPForward: "127.0.0.1:9" } };
  const Web: any = {};
  if (want.secure) {
    TCP[443] = { HTTPS: true };
    Web[`${name}:443`] = { Handlers: { "/": { Proxy: APP } } };
  }
  if (want.shared) {
    TCP[PUBLIC_PORT] = { HTTPS: true };
    // Tailscale retire le chemin de montage avant de transmettre : on le remet dans l'adresse de destination.
    Web[`${name}:${PUBLIC_PORT}`] = { Handlers: Object.fromEntries(SHARED.map((path) => [path, { Proxy: APP + path.replace(/\/$/, "") }])) };
  }
  await local("POST", "serve-config", { TCP, Web, ...(want.shared ? { AllowFunnel: { [`${name}:${PUBLIC_PORT}`]: true } } : {}) });
  await local("PATCH", "prefs", { ShieldsUp: false, ShieldsUpSet: true });
}

export async function openSecure(): Promise<string> {
  ours();
  const now = await current();
  if (now.status.BackendState !== "Running" || !now.name) throw new Error("Relie d’abord Open-Pokko à Tailscale.");
  await write(now.name, now.status, { secure: true, shared: now.shared });
  return `https://${now.name}`;
}

export async function closeSecure() {
  ours();
  const now = await current();
  await write(now.name, now.status, { secure: false, shared: now.shared });
}

// Ouvre l'adresse publique, pour un premier lien de partage. Funnel doit être permis dans Tailscale.
export async function openPublic(): Promise<string> {
  if (shareUrl()) return shareUrl();
  if (!proxy()) throw new Error("Pour partager par lien, relie Open-Pokko à Tailscale : Connecteurs → Serveurs → Se connecter.");
  const now = await current();
  if (now.status.BackendState !== "Running" || !now.name) throw new Error("Pour partager par lien, relie Open-Pokko à Tailscale : Connecteurs → Serveurs → Se connecter.");
  const allowed = Object.keys(now.status.Self?.CapMap ?? {}).some((cap) => cap === "funnel" || (cap.includes("/cap/funnel-ports") && new RegExp(`[=,]${PUBLIC_PORT}(,|$)`).test(cap)));
  if (!allowed) throw new Error("Funnel n’est pas permis dans ton Tailscale. Ajoute l’attribut « funnel » à cet appareil, puis réessaie : https://tailscale.com/kb/1223/funnel");
  if (!now.shared) await write(now.name, now.status, { secure: now.secure, shared: true });
  return `https://${now.name}:${PUBLIC_PORT}`;
}

// Plus aucun lien : l'adresse publique se referme.
export async function closePublic() {
  if (shareUrl() || !proxy()) return;
  const now = await current();
  if (now.shared) await write(now.name, now.status, { secure: now.secure, shared: false });
}

const tailscaleIp = (host: string) => {
  const [a, b] = host.split(".").map(Number);
  return (net.isIPv4(host) && a === 100 && b >= 64 && b <= 127) || host.toLowerCase().startsWith("fd7a:115c:a1e0:");
};

// Par où joindre une machine : son adresse, et le proxy s'il le faut.
async function route(host: string): Promise<{ host: string; proxy: string }> {
  const name = host.replace(/^\[|\]$/g, "");
  const short = !net.isIP(name) && !name.includes(".") && name !== "localhost";
  if (!tailscaleIp(name) && !name.endsWith(".ts.net") && !short) return { host: name, proxy: "" };
  const network = await tailnet();
  const known = network.machines.find((m) => m.name === name.toLowerCase() || m.dns === name.toLowerCase());
  // Un nom court inconnu est une machine du réseau local (ou un conteneur voisin).
  if (short && !known) return { host: name, proxy: "" };
  return { host: known?.ip ?? name, proxy: network.managed && network.state === "on" ? proxy() : "" };
}

// Ouvre une connexion TCP vers une machine, du réseau Tailscale ou non.
export async function dial(host: string, port: number, ms = 12_000): Promise<Duplex> {
  const to = await route(host);
  return new Promise((resolve, reject) => {
    const unreachable = () => reject(new Error(`Machine injoignable : ${host}. Vérifie qu’elle est allumée et que l’adresse est bonne.`));
    if (!to.proxy) {
      const direct = net.connect({ host: to.host, port });
      direct.setTimeout(ms, () => direct.destroy(new Error("délai")));
      direct.once("connect", () => {
        direct.setTimeout(0);
        direct.removeListener("error", unreachable);
        resolve(direct);
      });
      return direct.once("error", unreachable);
    }
    const url = new URL(to.proxy);
    const request = http.request({ host: url.hostname, port: url.port, method: "CONNECT", path: `${net.isIPv6(to.host) ? `[${to.host}]` : to.host}:${port}`, timeout: ms });
    request.once("connect", (response, tunnel, head) => {
      if (response.statusCode !== 200) {
        tunnel.destroy();
        return unreachable();
      }
      if (head.length) tunnel.unshift(head);
      tunnel.setTimeout(0);
      resolve(tunnel);
    });
    // Une réponse ordinaire : le proxy a refusé le tunnel.
    request.once("response", unreachable);
    request.once("timeout", () => request.destroy(new Error("délai")));
    request.once("error", unreachable);
    request.end();
  });
}

// Comme fetch, mais sait joindre les machines du réseau Tailscale.
export const privateFetch = (async (input: any, init?: any) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const to = await route(url.hostname);
  if (!to.proxy && to.host === url.hostname.replace(/^\[|\]$/g, "")) return fetch(input, init);
  const key = to.proxy || to.host;
  const agents: Map<string, any> = ((globalThis as any).__pokkoTailAgents ??= new Map());
  let dispatcher = agents.get(key);
  if (!dispatcher) {
    const family = net.isIPv6(to.host) ? 6 : 4;
    dispatcher = to.proxy
      ? new ProxyAgent(to.proxy)
      : new Agent({ connect: { lookup: (_: string, options: any, done: any) => (options.all ? done(null, [{ address: to.host, family }]) : done(null, to.host, family)) } as any });
    agents.set(key, dispatcher);
  }
  return undiciFetch(url, { ...init, dispatcher });
}) as unknown as typeof fetch;
