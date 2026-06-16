import { RequestContext } from '../src/types';
import { IncomingMessage, ServerResponse } from 'http';
import { Socket } from 'net';

export function createMock(): RequestContext {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  const res = new ServerResponse(req);

  req.method = 'GET';
  req.url = '/';
  req.headers = {};

  return {
    requestId: 'test-request-id',
    startTime: Date.now(),
    req,
    res,
    method: 'GET',
    path: '/',
    query: {},
    headers: {},
    params: {},
    attributes: {},
    terminated: false,
  };
}

export function createMockRequest(
  method: string = 'GET',
  url: string = '/',
  headers: Record<string, string> = {}
): IncomingMessage {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = headers;
  return req;
}

export function createMockResponse(): ServerResponse {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  return new ServerResponse(req);
}
