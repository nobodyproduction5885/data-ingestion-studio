import { isPlainObject } from "./canonical";
import type { DataRecord, ValidationIssue } from "./types";

// Reviewed code only. Profile documents cannot select modules or provide executable logic.
export const DOMAIN_VALIDATORS: Readonly<Record<string, (record: DataRecord) => ValidationIssue[]>> = Object.freeze({
  "texas-species-reference@1.0": (record: DataRecord): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];

    const scientificName = record.scientificName;
    if (
      typeof scientificName === "string" &&
      !/^[A-Z][\p{L}-]+\s+[a-z][\p{L}-]+(?:\s+[a-z][\p{L}-]+)?$/u.test(scientificName)
    ) {
      issues.push({
        code: "scientific_name_shape",
        severity: "warning",
        path: "data.scientificName",
        message:
          "Scientific name does not look like a conventional binomial or trinomial; verify the taxonomic identity.",
      });
    }

    return issues;
  },
  "prompt-vault-prompt@1.0": (record: DataRecord): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];

    if (typeof record.body === "string" && record.body.trim().length < 24) {
      issues.push({
        code: "prompt_too_short",
        severity: "warning",
        path: "data.body",
        message: "Prompt body is unusually short and may not be reusable.",
      });
    }

    return issues;
  },
  "true-false-assessment-question@1.0": (record: DataRecord): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];

    for (const field of ["truePoints", "falsePoints"]) {
      const value = record[field];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          code: "points_not_numeric",
          severity: "error",
          path: `data.${field}`,
          message: `${field} must be a finite number.`,
        });
      }
    }

    return issues;
  },
  "planner-template@1.0": (record: DataRecord): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];

    if (!Array.isArray(record.buckets) || record.buckets.length === 0) {
      issues.push({
        code: "buckets_required",
        severity: "error",
        path: "data.buckets",
        message: "A planner template needs at least one bucket.",
      });
    }
    if (!Array.isArray(record.tasks)) {
      issues.push({
        code: "tasks_not_array",
        severity: "error",
        path: "data.tasks",
        message: "Planner tasks must be an array.",
      });
    } else {
      const taskIds = new Set<string>();
      for (const [index, task] of record.tasks.entries()) {
        if (!isPlainObject(task) || typeof task.id !== "string" || typeof task.title !== "string") {
          issues.push({
            code: "task_shape",
            severity: "error",
            path: `data.tasks[${index}]`,
            message: "Each task needs a stable id and title.",
          });
          continue;
        }
        if (taskIds.has(task.id)) {
          issues.push({
            code: "duplicate_task_id",
            severity: "error",
            path: `data.tasks[${index}].id`,
            message: `Task id “${task.id}” is duplicated inside the template.`,
          });
        }
        taskIds.add(task.id);
      }
    }

    return issues;
  },
  "ontology-term@1.0": (record: DataRecord): ValidationIssue[] => {
    const issues: ValidationIssue[] = [];
    if (record.relationships !== undefined) {
      if (!Array.isArray(record.relationships)) {
        issues.push({
          code: "relationships_not_array",
          severity: "error",
          path: "data.relationships",
          message: "Relationships must be an array.",
        });
      } else {
        record.relationships.forEach((relationship, index) => {
          if (
            !isPlainObject(relationship) ||
            typeof relationship.type !== "string" ||
            typeof relationship.targetTerm !== "string"
          ) {
            issues.push({
              code: "relationship_shape",
              severity: "error",
              path: `data.relationships[${index}]`,
              message: "Each relationship needs a type and targetTerm.",
            });
          }
        });
      }
    }
    return issues;
  },
});
