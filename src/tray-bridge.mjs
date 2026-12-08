import { createInterface } from 'node:readline';
import { createService, dispatch } from './service.mjs';

const service = createService();
const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of requests) {
  let request;
  try {
    request = JSON.parse(line);
    const result = await dispatch(service, request.action, request.input);
    process.stdout.write(JSON.stringify({ id: request.id, result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ id: request?.id, error: error.message }) + '\n');
  }
}
