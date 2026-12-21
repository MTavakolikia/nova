/** Structured logger for the Node-side (non-Next) server modules. */
function emit(level, obj) {
  const entry = { ts: new Date().toISOString(), level, ...obj };
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  info: (obj) => emit("info", obj),
  warn: (obj) => emit("warn", obj),
  error: (obj) => emit("error", obj),
  debug: (obj) => {
    if (process.env.NODE_ENV !== "production") emit("debug", obj);
  },
};
