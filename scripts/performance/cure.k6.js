import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { scenario } from 'k6/execution';

const web = __ENV.WEB_ORIGIN || 'http://host.docker.internal:3001';
const api = __ENV.API_ORIGIN || 'http://host.docker.internal:3000';
const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal):\d{1,5}$/;
if (![web, api].every((origin) => localOrigin.test(origin))) {
  throw new Error('This workload accepts local Cure origins only.');
}

http.setResponseCallback(http.expectedStatuses(200));
const mode = __ENV.MODE || 'smoke';
const routes = [
  ['signin', web + '/sign-in'],
  ['signup', web + '/sign-up'],
  ['health', api + '/api/v1/health'],
  ['readiness', api + '/api/v1/ready'],
];
for (const [role, pages] of [
  ['PATIENT', ['doctors', 'appointments', 'messages', 'notifications', 'profile', 'api/booking', 'api/chat/conversations', 'api/notifications/unread-count']],
  ['DOCTOR', ['doctor', 'doctor/appointments', 'doctor/schedule', 'doctor/settlements', 'api/booking']],
  ['ADMIN', ['admin', 'admin/appointments', 'admin/users', 'admin/specialties', 'admin/settlements']],
]) {
  const session = __ENV[role + '_SESSION'];
  if (session) for (const page of pages) routes.push([role.toLowerCase() + '/' + page, web + '/' + page, session]);
}

function positiveInt(name, defaultValue) {
  const value = Number(__ENV[name] || defaultValue);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + ' must be a positive integer.');
  return value;
}

const targetRate = positiveInt('TARGET_RPS', 100000);
const targetVUs = positiveInt('TARGET_VUS', 10000);
const maxVUs = positiveInt('MAX_VUS', 256);
const throttled = new Counter('throttled_requests');
const serverErrors = new Counter('server_errors');
const successfulRequests = new Counter('successful_requests');
const rateStages = [...new Set([20, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, targetRate]
  .filter((level) => level <= targetRate))].map((target) => ({ target, duration: '8s' }));
const vusStages = [...new Set([5, 25, 100, 250, 500, 1000, 2500, 5000, targetVUs]
  .filter((level) => level <= targetVUs))].map((target) => ({ target, duration: '8s' }));
const configurations = {
  smoke: { executor: 'shared-iterations', vus: 1, iterations: routes.length, maxDuration: '45s' },
  rate: {
    executor: 'ramping-arrival-rate', startRate: 1, timeUnit: '1s',
    preAllocatedVUs: maxVUs,
    stages: [...rateStages, { target: targetRate, duration: '15s' }],
  },
  concurrency: {
    executor: 'ramping-vus', startVUs: 0,
    stages: [...vusStages, { target: targetVUs, duration: '15s' }],
    gracefulRampDown: '0s',
  },
};
if (!configurations[mode]) throw new Error('MODE must be smoke, rate, or concurrency.');
export const options = {
  discardResponseBodies: true,
  scenarios: { cure: { ...configurations[mode], gracefulStop: '3s' } },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: [{ threshold: 'rate<0.01', abortOnFail: true, delayAbortEval: '8s' }],
    http_req_duration: [{ threshold: 'p(95)<1000', abortOnFail: true, delayAbortEval: '12s' }],
    ...(mode === 'rate' ? { dropped_iterations: [{ threshold: 'count<1', abortOnFail: true, delayAbortEval: '12s' }] } : {}),
  },
};

export default function () {
  const [name, url, session] = routes[scenario.iterationInTest % routes.length];
  const response = http.get(url, {
    tags: { name },
    cookies: session ? { cure_access: session } : {},
    redirects: 0,
    timeout: '3s',
  });
  if (response.status === 429) throttled.add(1);
  if (response.status >= 500) serverErrors.add(1);
  if (check(response, { 'expected HTTP 200': (result) => result.status === 200 })) successfulRequests.add(1);
  if (mode === 'concurrency') sleep(0.1);
}
