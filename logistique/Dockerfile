FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 4200
# Applies the schema (creates the database if missing), then starts the server.
CMD ["npm", "start"]
