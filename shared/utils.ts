import pino from "pino";

let _logger = pino();

export const logger = new Proxy(_logger, {
  get(_target, prop) {
    return Reflect.get(_logger, prop);
  },
});

/** Replace the logger instance (e.g. to add pino-pretty transport). */
export function setLogger(newLogger: typeof _logger) {
  _logger = newLogger;
}
