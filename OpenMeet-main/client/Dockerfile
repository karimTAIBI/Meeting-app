FROM node:20-alpine AS build
WORKDIR /app

# Build-time configuration. Vite inlines `import.meta.env.VITE_*` at build,
# not at runtime, so these MUST be set before `npm run build`.
ARG VITE_SIGNALING_URL=
ARG VITE_TRANSCRIPTION_WS_URL=
ARG VITE_TRANSLATION_HTTP_URL=
ENV VITE_SIGNALING_URL=$VITE_SIGNALING_URL \
    VITE_TRANSCRIPTION_WS_URL=$VITE_TRANSCRIPTION_WS_URL \
    VITE_TRANSLATION_HTTP_URL=$VITE_TRANSLATION_HTTP_URL

COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
