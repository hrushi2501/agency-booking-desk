import { createServer } from 'node:http';
import handler from './server.mjs';

const { PORT = '3000', BIND_HOST = '127.0.0.1', ORIGIN = 'http://localhost:3000' } = process.env;
createServer(handler).listen(Number(PORT), BIND_HOST, () => console.log('Agency Booking Desk: ' + ORIGIN));
