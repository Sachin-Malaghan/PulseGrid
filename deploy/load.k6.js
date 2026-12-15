// k6 run -e BASE=https://staging.example.com -e KEY=mk_... deploy/load.k6.js
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = { vus: 20, duration: '2m', thresholds: { http_req_duration: ['p(95)<300'], http_req_failed: ['rate<0.01'] } };
const headers = { authorization: `Bearer ${__ENV.KEY}` };

export default function () {
  check(http.get(`${__ENV.BASE}/healthz`), { healthy: r => r.status === 200 });
  check(http.get(`${__ENV.BASE}/api/v1/posts?limit=20`, { headers }), { listed: r => r.status === 200 || r.status === 429 });
  sleep(1);
}
