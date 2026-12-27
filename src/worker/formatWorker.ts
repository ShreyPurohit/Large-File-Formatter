import { parentPort } from 'node:worker_threads';
import { formatToEdits } from '../engine/formatEdits';
import { formatFile } from './formatFile';
import { WorkerMessage, WorkerRequest } from './protocol';

const PROGRESS_INTERVAL_MS = 200;

const port = parentPort;
if (port === null) {
    throw new Error('The format worker must run as a worker thread.');
}

const send = (message: WorkerMessage): void => port.postMessage(message);

port.on('message', (request: WorkerRequest) => {
    try {
        if (request.kind === 'text') {
            const { language, text, options, range } = request;
            send({ kind: 'done', outcome: formatToEdits(language, text, options, range) });
            return;
        }
        let reportedAt = 0;
        const outcome = formatFile(request, (fraction) => {
            if (Date.now() - reportedAt >= PROGRESS_INTERVAL_MS) {
                reportedAt = Date.now();
                send({ kind: 'progress', fraction });
            }
        });
        send({ kind: 'done', outcome });
    } catch (error: unknown) {
        send({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
});
