# Self-Hosted Sri Lanka OSRM (OPEN-04)

Run a dedicated Sri Lanka road-routing server (~512 MB RAM, ~$10–15/mo VPS) to remove public OSRM rate limits:

```bash
mkdir -p data
curl -L -o data/sri-lanka-latest.osm.pbf https://download.geofabrik.de/asia/sri-lanka-latest.osm.pbf
docker run --rm -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend:v5.27.1 osrm-extract -p /opt/car.lua /data/sri-lanka-latest.osm.pbf
docker run --rm -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend:v5.27.1 osrm-partition /data/sri-lanka-latest.osrm
docker run --rm -v "$PWD/data:/data" ghcr.io/project-osrm/osrm-backend:v5.27.1 osrm-customize /data/sri-lanka-latest.osrm
docker compose up -d
```

Then set `OSRM_BASE_URL=https://osrm.yamu.taxi` in Vercel `yamu-api`.
