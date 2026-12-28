FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-dejavu-core fonts-noto-core ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js tv.html icon.png org.tvkiosk.app_*.ipk ./
ENV CHROMIUM=/usr/bin/chromium TZ=Europe/Amsterdam
EXPOSE 8099
CMD ["node", "server.js"]
