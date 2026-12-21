export type { BoardClient, Clients } from "./utilities/events.ts";

export type TaskEvent = {
  id: number;
  taskId: string;
  type: string;
};

export type SubAppPlugin = {
  mount: string;
  name: string;
  register: (app: Hono, clients: Clients, dbArg?: string) => void;
};