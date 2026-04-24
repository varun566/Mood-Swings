# Deploy Mood Swings

## Frontend (Recommended: Netlify)

1. Push this project to your own GitHub repository.
2. In Netlify, click **Add new site** -> **Import from Git**.
3. Select your repo and deploy with these settings:
   - Base directory: `web-app/frontend`
   - Build command: `npm ci && npm run build`
   - Publish directory: `dist`
4. Deploy.

This repo includes a root `netlify.toml`, so Netlify should auto-detect the same settings.

## Optional Backend (Render)

If you later wire frontend calls to the FastAPI backend, deploy it on Render using `render.yaml` in this repo.
