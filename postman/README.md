Import `AI-CV-Analyzer.postman_collection.json` into Postman (or open the Git-synced
folder `collections/CareerLens - API and Integration Tests`).

All calls go through the API Gateway (`{{baseUrl}}`, default `http://localhost:8080`);
the services are not published on the host.

JWT: run **Login (JWT)** first. It stores the access token in the collection variable
`{{token}}`, and every `/api/*` request sends `Authorization: Bearer {{token}}`.
Credentials are the collection variables `username` / `password` (default `admin` / `admin123`).
**API without token (401)** and **Login - wrong password (401)** show the gateway rejecting requests.

Create CV/JD requests save returned IDs into collection variables. The analysis request saves
its ID for the result, skill-gap, recommendation and **Insights** requests (the Insights requests
check that the `analysis.completed` event went through RabbitMQ to insight-worker).
Sample files are in `fixtures/`; in Postman Desktop set the working directory to this folder.

Run from the terminal with Newman:

```bash
npx --yes newman run postman/AI-CV-Analyzer.postman_collection.json --working-dir postman --reporters cli
```
