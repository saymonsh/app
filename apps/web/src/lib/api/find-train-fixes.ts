import { createServerFn } from "@tanstack/react-start"
import { latestFixes } from "./train-fixes"

function validate(input: unknown): number[] {
  if (!Array.isArray(input) || input.length > 8 || !input.every((n) => Number.isInteger(n) && n > 0))
    throw new Error("Invalid train numbers")
  return input
}

export const findTrainFixes = createServerFn({ method: "POST" })
  .validator(validate)
  .handler(({ data }) => latestFixes(data))
