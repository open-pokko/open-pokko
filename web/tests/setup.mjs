// Permet à Node de lire lib/ tel quel : raccourci « @/ », imports sans extension, JSON. Aucune dépendance.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { enableCompileCache, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
// Une base de données neuve et jetable : jamais celle de l'instance.
process.env.POKKO_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "pokko-test-"));
process.on("exit", () => {
  // Windows n'efface pas un fichier ouvert.
  if (globalThis.__pokkoDb?.isOpen) globalThis.__pokkoDb.close();
  rmSync(process.env.POKKO_DATA_DIR, { recursive: true, force: true, maxRetries: 3 });
});

// Chaque fichier de tests relit les mêmes modules : gardés compilés, ils démarrent bien plus vite.
enableCompileCache(path.join(ROOT, "node_modules/.cache/tests"));

registerHooks({
  resolve(specifier, context, next) {
    const base = specifier.startsWith("@/") ? path.join(ROOT, specifier.slice(2)) : specifier.startsWith(".") && context.parentURL ? path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier) : null;
    if (base?.startsWith(ROOT) && !base.includes("node_modules")) {
      const file = [base, `${base}.ts`].find((f) => path.extname(f) && existsSync(f));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true, ...(file.endsWith(".ts") && { format: "module-typescript" }), ...(file.endsWith(".json") && { importAttributes: { type: "json" } }) };
    }
    if (/^next\/[\w-]+$/.test(specifier)) return next(`${specifier}.js`, context);
    return next(specifier, context);
  },
});
