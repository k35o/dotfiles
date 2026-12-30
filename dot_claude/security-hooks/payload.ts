import process from 'node:process';
import { text } from 'node:stream/consumers';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readPayload(): Promise<Record<string, unknown>> {
  const raw = await text(process.stdin);
  const payload: unknown = raw.trim() ? JSON.parse(raw) : {};
  return isRecord(payload) ? payload : {};
}

export async function readCommand(): Promise<string> {
  const { tool_input: input } = await readPayload();
  const command = isRecord(input) ? input['command'] : undefined;
  return typeof command === 'string' ? command : '';
}
