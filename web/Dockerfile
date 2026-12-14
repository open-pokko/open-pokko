# Open-Pokko sous Docker, avec mises à jour à chaud.
# L'image ne contient que l'outillage (Node, git). Au premier démarrage, le conteneur clone le dépôt
# de la machine hôte dans un volume, compile et lance le superviseur (scripts/serve.mjs) :
# Réglages → Mises à jour fait ensuite git pull + build + bascule sans recréer le conteneur.
# Node 22.13+ pour node:sqlite.

FROM node:26-bookworm-slim
# Chromium est le navigateur des Poks.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates chromium fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/* \
  && git config --system safe.directory '*' \
  && mkdir -p /data /srv/app && chown node:node /data /srv/app
# Pas de COPY --chmod : il exige BuildKit, absent de certaines installations de Docker.
COPY docker-entrypoint.sh /usr/local/bin/pokko
RUN chmod 755 /usr/local/bin/pokko
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_NO_WARNINGS=1 \
    PORT=3000 \
    POKKO_HOST=0.0.0.0 \
    POKKO_DATA_DIR=/data \
    POKKO_BROWSER_PATH=/usr/bin/chromium \
    POKKO_BROWSER_NO_SANDBOX=1
USER node
VOLUME ["/data", "/srv/app"]
EXPOSE 3000
# Le premier démarrage installe et compile : on laisse jusqu'à 10 minutes.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10m --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/setup').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pokko"]
