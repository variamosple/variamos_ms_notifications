/** Low-level stream writer used exclusively by JsonLoggerService. */
export const writeLogLine = (
  stream: "stdout" | "stderr",
  line: string,
): void => {
  (stream === "stdout" ? process.stdout : process.stderr).write(line);
};
