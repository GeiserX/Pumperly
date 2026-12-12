# Run on Kubernetes with Helm

This page installs Pumperly on a Kubernetes cluster with the Helm chart in [`charts/pumperly`](<https://github.com/GeiserX/Pumperly/tree/main/charts/pumperly>). It lists what the chart deploys, the values that matter, and the steps the chart does not do for you.

## What the chart deploys

| Component | Kind | On by default | Notes |
| --- | --- | --- | --- |
| The app | Deployment, Service, ServiceAccount | yes | One replica, `Recreate` updates. Service on port 3000. |
| Ingress | Ingress | no | Turn on with `ingress.enabled`. |
| PostGIS | StatefulSet, Service | yes | `postgis/postgis:17-3.4-alpine`, 5 GiB volume. |
| Credentials | Secret | yes | Holds `DATABASE_URL`, the PostGIS login and any API keys. Skipped when you set `existingSecret`. |
| Valhalla | Deployment, Service, PersistentVolumeClaim | no | Routing. 100 GiB volume. |
| Photon | Deployment, Service, PersistentVolumeClaim | no | Address search. 300 GiB volume. You supply the image. |
| PodDisruptionBudget | PodDisruptionBudget | no | For the app. With the default `minAvailable: 1` it blocks node drains. See [Node drains and the disruption budget](<#node-drains-and-the-disruption-budget>). |
| Connection test | Pod, Helm test hook | on `helm test` | Requests `/api/config` from the app's Service. |

The app pod also has up to two init containers, which run before the app starts:

- `wait-for-database` waits until the database port answers, for up to `waitForDatabase.timeoutSeconds` (300 by default).
- `migrate` runs `node migrate.mjs` in the app image. It applies the SQL migrations the image ships that the database has not recorded yet, and the app starts only if that succeeds. See [The schema](<#the-schema>).

The chart requires Kubernetes 1.21 or newer.

## Install

### 1\. Add the chart repository

```
helm repo add pumperly https://geiserx.github.io/Pumperly
helm repo update
```

### 2\. Write a values file

Start from this `my-values.yaml` and change what you need:

```
config:
  defaultCountry: "ES"
  enabledCountries: "ES,PT"

apiKeys:
  openChargeMap: "your-ocm-key"

ingress:
  enabled: true
  className: nginx
  hosts:
    - host: pumperly.example.com
      paths:
        - path: /
          pathType: Prefix
```

- The release workflow keeps the default `image.tag` in sync with the chart’s `appVersion`. To override it, set `image.tag` to a [release version](<https://github.com/GeiserX/Pumperly/releases>) without the `v`.
- Every value under `config` is a string. The chart's schema rejects numbers and booleans there. With `--set`, use `--set-string`, for example `--set-string config.evEnabled=0`.
- The database password is generated on first install, 24 random characters, and kept across upgrades. Set `postgis.auth.password` only if you want to choose it.

The bundled `postgis/postgis:17-3.4-alpine` image is amd64-only. On a cluster with both arm64 and amd64 nodes, add this to `my-values.yaml` to schedule the database on an amd64 node.

```
postgis:
  nodeSelector:
    kubernetes.io/arch: amd64
```

On an arm64-only cluster, use an arm64 PostGIS image or [an external database](<#the-database>). The selector above would leave the database pod pending. Pick an image with PostgreSQL 17 and PostGIS 3.4 or later. If the volume already holds data, keep the base system that created it: Alpine for the chart default, or Debian if you overrode the image with a Debian one. Debian and Alpine sort text differently, so switching between them leaves text indexes in the wrong order. The chart turns on WAL compression only for `postgis/postgis`. To keep it on another image, set `postgis.extraArgs` yourself, but only if that image’s PostgreSQL build includes lz4. Without lz4, PostgreSQL refuses to start.

### 3\. Install

```
helm install pumperly pumperly/pumperly -f my-values.yaml
```

With the release name `pumperly`, the objects are called `pumperly` (the app), `pumperly-postgis`, `pumperly-valhalla`, `pumperly-photon` and `pumperly-secret`. A release name that contains `pumperly`, such as `my-pumperly`, is used as it is: `my-pumperly`, `my-pumperly-postgis` and so on. Any other release name gets `-pumperly` appended: `maps` gives `maps-pumperly`, `maps-pumperly-postgis` and so on.

### 4\. Create the schema

The `migrate` init container does this before the app's first start, and again on every later start, applying only what the database has not recorded yet. There is nothing to run by hand. Read what it did with:

```
kubectl logs deployment/pumperly -c migrate
```

The last line is `migrate: N migration(s) applied, schema up to date`. If you set `databaseInit.enabled: false`, apply the migrations yourself as described in [The schema](<#the-schema>), then restart the app so its first scrapes run against the new tables.

### 5\. Check it

```
helm test pumperly
kubectl logs deployment/pumperly -f
```

Without an ingress, reach the app through a port forward and open [http://127.0.0.1:3000](<http://127.0.0.1:3000>):

```
kubectl port-forward svc/pumperly 3000:3000
```

The log lines and the checks are the same as with Docker. See [What happens on first start](<https://geiserx.github.io/Pumperly/getting-started/first-start/index.md>).

## The schema

The app never creates its tables. They come from the SQL migrations under `prisma/migrations`, which the image carries together with `migrate.mjs`, the script that applies them. The chart's `migrate` init container, on by default, runs that script in the app image before the app starts: one transaction per migration, recorded in Prisma's history table `_prisma_migrations`, and the app does not start if a migration fails. [Apply new migrations](<https://geiserx.github.io/Pumperly/operations/upgrading/index.md#apply-new-migrations>) describes what the script does and what it refuses.

> [!CAUTION]
>
> **Do not use `prisma db push` to create the schema**
>
> Chart versions before 0.2.0 ran `npx prisma db push` in this init container. That never worked: the image carries neither the Prisma CLI nor `prisma/schema.prisma`, and that file does not declare the `geom` column every scraper writes. Build the schema from the migrations.

With `databaseInit.enabled: false`, apply the migrations yourself with the same script, for example as a one-off pod that can reach the database:

```
kubectl run pumperly-migrate --rm -it --restart=Never \
  --image=drumsergio/pumperly:<release> \
  --env=DATABASE_URL=postgresql://pumperly:<password>@<database host>:5432/pumperly \
  -- node migrate.mjs
```

With `databaseInit.enabled: true`, the chart refuses to render when `replicaCount` is above 1, so that two pods never change the schema at once.

## Values that matter

The full [`values.yaml`](<https://github.com/GeiserX/Pumperly/blob/main/charts/pumperly/values.yaml>) is included at the end of this page. [`values.schema.json`](<https://github.com/GeiserX/Pumperly/blob/main/charts/pumperly/values.schema.json>) checks the type of each value when you install or upgrade, and rejects the wrong one before anything reaches the cluster. It checks types and a few ranges, such as ports and probe timings. It does not reject unknown keys, so a typo is ignored rather than reported.

### The app

| Value | Default | Sets |
| --- | --- | --- |
| `image.repository` | `drumsergio/pumperly` | The app image. |
| `image.tag` | Matches `appVersion` | The app and migration image version. |
| `replicaCount` | `1` | Keep it at 1. The scrapers run inside the app, so a second replica scrapes every source twice. |
| `deploymentStrategy.type` | `Recreate` | Stops the old pod before the new one starts, so two scheduler copies never overlap. |
| `config.defaultCountry` | `"ES"` | `PUMPERLY_DEFAULT_COUNTRY` |
| `config.enabledCountries` | `""` (every scraper) | `PUMPERLY_ENABLED_COUNTRIES` |
| `config.defaultFuel` | `""` (per country) | `PUMPERLY_DEFAULT_FUEL` |
| `config.clusterStations` | `"true"` | `PUMPERLY_CLUSTER_STATIONS` |
| `config.scrapeIntervalHours` | `""` (built-in defaults) | `PUMPERLY_SCRAPE_INTERVAL_HOURS` |
| `config.evEnabled` | `""` (on) | `PUMPERLY_EV_ENABLED` |
| `resources` | 250m CPU and 256 MiB requested, 1 GiB limit | The app container. |

An empty string leaves the variable unset, so the app uses its own default. See [Environment variables](<https://geiserx.github.io/Pumperly/reference/environment-variables/index.md>).

### API keys and other settings

| Value | Sets |
| --- | --- |
| `apiKeys.tankerkoenig` | `TANKERKOENIG_API_KEY` |
| `apiKeys.openChargeMap` | `PUMPERLY_OCM_API_KEY` |
| `apiKeys.fuelpricesDk` | `FUELPRICES_DK_API_KEY` |
| `existingSecret` | Use your own Secret instead of the chart's. |
| `extraEnv`, `extraEnvFrom` | Any other variable. |

The chart stores the three keys above in its Secret. It has no value for other keys, such as `PUMPERLY_REVE_API_KEY` or `NSW_FUEL_API_KEY`, or for settings such as `PUMPERLY_DE_EV_SOURCE`. Pass them with `extraEnv`, or keep them in a Secret of your own and load it with `extraEnvFrom`:

```
extraEnvFrom:
  - secretRef:
      name: pumperly-extra-keys
extraEnv:
  - name: PUMPERLY_SCRAPE_INTERVAL_FR
    value: "2"
```

With `existingSecret`, your Secret must hold `DATABASE_URL`. With the bundled PostGIS it must also hold `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`. It may hold `TANKERKOENIG_API_KEY`, `PUMPERLY_OCM_API_KEY` and `FUELPRICES_DK_API_KEY`. The app reads each key from the Secret only when the matching `apiKeys` value is non-empty.

### The database

| Value | Default | Sets |
| --- | --- | --- |
| `postgis.enabled` | `true` | Run PostGIS in the release. |
| `postgis.auth.username`, `postgis.auth.database` | `pumperly` | The login and database name. |
| `postgis.auth.password` | `""` (generated) | The password. |
| `postgis.persistence.size` | `5Gi` | The database volume. |
| `postgis.resources` | 250m CPU and 512 MiB requested, 4 GiB limit | The PostGIS container. |
| `postgis.extraArgs` | unset | Arguments for the postgres server. Unset means `["-c", "wal_compression=lz4"]` on the `postgis/postgis` image at major 15 or later, and none on any other image or tag. Set a list to choose your own, or `[]` for none. Turn lz4 off only after a clean shutdown, because lz4 WAL needs an lz4 build to replay after a crash. |
| `externalDatabase.url` | `""` | A full connection string for your own PostGIS. |
| `externalDatabase.host`, `port`, `user`, `password`, `database` | `""`, `5432` | The same, in parts, used when `url` is empty. |
| `waitForDatabase.enabled` | `true` | The `wait-for-database` init container. |
| `databaseInit.enabled` | `true` | The `migrate` init container, which applies the image's migrations before the app starts. |

Use ASCII letters, digits, spaces, underscores and hyphens in `postgis.auth.database` and `externalDatabase.database`. The chart restricts these names because the database client can leave reserved characters such as `+` encoded in the URL path.

To use your own database, set `postgis.enabled: false` and fill `externalDatabase`. The database needs the PostGIS extension available. If you keep `waitForDatabase.enabled`, also set `externalDatabase.host`, even when you give a full `url`: the wait step probes that host.

### Routing and address search

| Value | Default | Sets |
| --- | --- | --- |
| `valhalla.enabled` | `false` | Run Valhalla in the release. The app then gets `VALHALLA_URL` pointing at it. |
| `valhalla.tileUrls` | the Spain extract from Geofabrik | Which OpenStreetMap extract to build routing tiles from. |
| `valhalla.persistence.size` | `100Gi` | The tile volume. `existingClaim` reuses one you made. |
| `valhalla.resources` | 1 CPU and 4 GiB requested, 24 GiB limit | The build needs the memory. |
| `photon.enabled` | `false` | Run Photon in the release. The app then gets `PHOTON_URL` pointing at it. |
| `photon.image`, `photon.command`, `photon.args` | empty | Photon has no official image, so the chart has no default. With Photon on, the chart refuses to render until you set `photon.image.repository` and `photon.image.tag`. `command` and `args` are optional and override the image's own. |
| `photon.persistence.size` | `300Gi` | The index volume, mounted at `/photon/photon_data`. |
| `externalServices.valhallaUrl`, `externalServices.photonUrl` | `""` | Use a Valhalla or Photon that runs elsewhere. Ignored when the bundled one is on. |

Startup probes check [Valhalla](<https://geiserx.github.io/Pumperly/configuration/routing-valhalla/index.md>) and [Photon](<https://geiserx.github.io/Pumperly/configuration/geocoding-photon/index.md#running-photon-with-helm>) every 30 seconds. Valhalla gets about 8 hours to build tiles (`valhalla.startupFailureThreshold: 960`) and Photon gets about 24 hours to import addresses (`photon.startupFailureThreshold: 2880`). Increase the corresponding threshold for slower builds. After the first successful response, liveness checks restart a container after three consecutive failures 30 seconds apart.

### Health checks

The app's startup, liveness and readiness probes all request `GET /api/config`. That route does not query the database, so a passing probe means the web server is up, not that the scrapes work. Check `/api/stats` for that. See [Check that it works](<https://geiserx.github.io/Pumperly/getting-started/first-start/index.md#check-that-it-works>).

### Node drains and the disruption budget

A PodDisruptionBudget tells Kubernetes how many pods it may evict at once during voluntary disruptions, such as `kubectl drain` or a node upgrade. The chart's is off by default.

If you turn it on with `podDisruptionBudget.enabled: true`, the chart default `minAvailable: 1` applies. The app runs one replica, so evicting that pod would leave zero available. Kubernetes refuses the eviction, and a drain of that node waits forever.

The template uses `minAvailable` whenever it is set, and reads `maxUnavailable` only when it is not. To allow the drain, clear `minAvailable` and set `maxUnavailable`:

```
podDisruptionBudget:
  enabled: true
  minAvailable: null
  maxUnavailable: 1
```

The app is then down while its pod moves to another node. The `Recreate` strategy makes an upgrade stop the pod the same way. A disruption budget cannot keep a single-replica app up, so leaving it off is also a sound choice.

## Before you expose it

The app speaks plain HTTP, has no login and sets no security headers. An Ingress, or whatever proxy sits in front of the Service, has to cover the rest. Three requirements come from how the app itself works:

| Requirement | Why |
| --- | --- |
| Replace `X-Forwarded-For` with the address the proxy saw | `/api/route`, `/api/route-stations` and `/api/route-detour` limit requests per client IP. They read the first `X-Forwarded-For` entry, then `X-Real-IP`. A controller that appends to a client-sent value lets the client pick its own IP and dodge the limit. A cloud load balancer in front of the controller counts as a proxy too: the controller should trust its address and no other. |
| Compress at the proxy | The app never compresses. Compression is off in [`next.config.ts`](<https://github.com/GeiserX/Pumperly/blob/main/next.config.ts>) so that streamed responses are not held back. |
| Do not buffer or compress `/api/route-detour` | It streams one JSON line per station as `application/x-ndjson`. Buffered or compressed, the browser sees nothing until the last line. The response sends `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`. nginx-based controllers read the first header and stop buffering. Check what yours does. |

Check your ingress controller's documentation for how it sets `X-Forwarded-For`, compression and response buffering. Pass its settings through `ingress.annotations`, or in the controller's own configuration.

The rest of the list is the same as with Docker Compose. [Before you expose it](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#before-you-expose-it>) on that page covers each item:

- [Security headers](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#security-headers>): the Content Security Policy the app needs and the other headers to add.
- [Rate limits](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#rate-limits>): `/api/geocode`, `/api/stations` and `/api/stations/nearest` have no limit inside the app.
- [The app still calls itself pumperly.com](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#the-app-still-calls-itself-pumperlycom>): the canonical URL, sitemap, robots file, legal dialogs and some scraper `User-Agent` headers name pumperly.com. No chart value changes them.
- [Data licences on a public instance](<https://geiserx.github.io/Pumperly/getting-started/docker-compose/index.md#data-licences-on-a-public-instance>): Portugal's fuel data and Mapa REVE are non-commercial only, and most sources require credit.

The chart already keeps PostGIS, Valhalla and Photon on `ClusterIP` Services, so nothing outside the cluster reaches them unless you add a route.

## Upgrade

```
helm repo update
helm upgrade pumperly pumperly/pumperly -f my-values.yaml
```

If you set `image.tag` in your values file, update it or remove the override to use the new chart default. The chart restarts the app pod when its generated Secret changes. [Upgrading](<https://geiserx.github.io/Pumperly/operations/upgrading/index.md>) covers database changes between versions.

## The full values file

> [!NOTE]
>
> **`charts/pumperly/values.yaml`**
>
> ```
> nameOverride: ""
> fullnameOverride: ""
>
> image:
>   repository: drumsergio/pumperly
>   pullPolicy: IfNotPresent
>   tag: "1.24.3"
>
> imagePullSecrets: []
>
> replicaCount: 1
>
> deploymentStrategy:
>   type: Recreate
>
> service:
>   type: ClusterIP
>   port: 3000
>   annotations: {}
>
> ingress:
>   enabled: false
>   className: ""
>   annotations: {}
>   hosts:
>     - host: pumperly.local
>       paths:
>         - path: /
>           pathType: Prefix
>   tls: []
>
> config:
>   defaultCountry: "ES"
>   enabledCountries: ""
>   defaultFuel: ""
>   clusterStations: "true"
>   scrapeIntervalHours: ""
>   evEnabled: ""
>
> apiKeys:
>   tankerkoenig: ""
>   openChargeMap: ""
>   fuelpricesDk: ""
>
> existingSecret: ""
>
> externalServices:
>   valhallaUrl: ""
>   photonUrl: ""
>
> postgis:
>   enabled: true
>   image:
>     repository: postgis/postgis
>     tag: "17-3.4-alpine"
>   # Extra arguments for the postgres server. Left unset, the chart adds
>   # ["-c", "wal_compression=lz4"] for the postgis/postgis image at major 15 or
>   # later: less WAL on any storage, a little CPU. Another image or an older tag
>   # gets no arguments. Set a list to choose your own, or [] for none.
>   extraArgs: null
>   auth:
>     username: pumperly
>     password: ""
>     database: pumperly
>   persistence:
>     enabled: true
>     size: 5Gi
>     accessModes:
>       - ReadWriteOnce
>     storageClass: ""
>   resources:
>     requests:
>       cpu: 250m
>       memory: 512Mi
>     limits:
>       memory: 4Gi
>   podAnnotations: {}
>   podLabels: {}
>   podSecurityContext: {}
>   securityContext: {}
>   nodeSelector: {}
>   tolerations: []
>   affinity: {}
>
> externalDatabase:
>   url: ""
>   host: ""
>   port: 5432
>   user: ""
>   password: ""
>   database: ""
>
> waitForDatabase:
>   enabled: true
>   image: busybox:1.36.1
>   timeoutSeconds: 300
>   resources: {}
>
> # -- Runs `node migrate.mjs` from the app image as an init container on every
> # -- pod start: it applies the SQL migrations the image ships that the database
> # -- has not recorded yet, so a release that adds one never runs on an old
> # -- schema. Disable it to apply migrations as a separate step of your own.
> databaseInit:
>   enabled: true
>   resources: {}
>
> valhalla:
>   enabled: false
>   image:
>     repository: ghcr.io/gis-ops/docker-valhalla/valhalla
>     tag: "3.5.1"
>   tileUrls: "https://download.geofabrik.de/europe/spain-latest.osm.pbf"
>   serverThreads: "4"
>   buildAdmins: "True"
>   buildTimeZones: "True"
>   persistence:
>     enabled: true
>     existingClaim: ""
>     size: 100Gi
>     accessModes:
>       - ReadWriteOnce
>     storageClass: ""
>   resources:
>     requests:
>       cpu: 1000m
>       memory: 4Gi
>     limits:
>       memory: 24Gi
>   podAnnotations: {}
>   podLabels: {}
>   podSecurityContext: {}
>   securityContext: {}
>   nodeSelector: {}
>   tolerations: []
>   affinity: {}
>
> photon:
>   enabled: false
>   image:
>     repository: ""
>     tag: ""
>   command: []
>   args: []
>   persistence:
>     enabled: true
>     existingClaim: ""
>     size: 300Gi
>     accessModes:
>       - ReadWriteOnce
>     storageClass: ""
>   resources:
>     requests:
>       cpu: 500m
>       memory: 2Gi
>     limits:
>       memory: 8Gi
>   podAnnotations: {}
>   podLabels: {}
>   podSecurityContext: {}
>   securityContext: {}
>   nodeSelector: {}
>   tolerations: []
>   affinity: {}
>
> resources:
>   requests:
>     cpu: 250m
>     memory: 256Mi
>   limits:
>     memory: 1Gi
>
> startupProbe:
>   enabled: true
>   httpGet:
>     path: /api/config
>     port: http
>   periodSeconds: 10
>   timeoutSeconds: 5
>   failureThreshold: 30
>
> livenessProbe:
>   enabled: true
>   httpGet:
>     path: /api/config
>     port: http
>   initialDelaySeconds: 30
>   periodSeconds: 10
>   timeoutSeconds: 5
>   failureThreshold: 3
>
> readinessProbe:
>   enabled: true
>   httpGet:
>     path: /api/config
>     port: http
>   initialDelaySeconds: 10
>   periodSeconds: 10
>   timeoutSeconds: 5
>   failureThreshold: 3
>
> podSecurityContext:
>   fsGroup: 1001
>   runAsNonRoot: true
>   runAsUser: 1001
>
> securityContext:
>   allowPrivilegeEscalation: false
>   capabilities:
>     drop:
>       - ALL
>
> serviceAccount:
>   create: true
>   annotations: {}
>   name: ""
>
> podDisruptionBudget:
>   enabled: false
>   minAvailable: 1
>   # maxUnavailable: 1
>
> podAnnotations: {}
> podLabels: {}
>
> extraEnv: []
> extraEnvFrom: []
> extraVolumes: []
> extraVolumeMounts: []
>
> nodeSelector: {}
> tolerations: []
> affinity: {}
> ```
