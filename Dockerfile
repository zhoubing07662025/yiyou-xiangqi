FROM node:22-alpine

WORKDIR /app

COPY package.json server.js ./
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3000
ENV ROOM_DATA_FILE=/app/data/rooms.json

VOLUME ["/app/data"]
EXPOSE 3000

CMD ["node", "server.js"]
