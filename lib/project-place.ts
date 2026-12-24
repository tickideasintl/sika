import type { ApiTransaction, ProjectCostGroup, TransactionType } from "@/types";

/** Stands for a cost that is being named with its first payment. */
export const NEW_COST = "__new__";

/** Where a payment sits on a project, while it is being chosen. */
export interface ProjectPlace {
  projectId: string | null;
  /** Null on income means the client paid. */
  costId: string | null;
  newName: string;
  newGroup: ProjectCostGroup;
}

export const NO_PLACE: ProjectPlace = { projectId: null, costId: null, newName: "", newGroup: "production" };

export const savedPlace = (payment: Pick<ApiTransaction, "project_id" | "project_cost_id">): ProjectPlace =>
  ({ ...NO_PLACE, projectId: payment.project_id, costId: payment.project_cost_id });

/** The project fields to save for a payment, or a sentence saying what is missing. */
export function placeFields(place: ProjectPlace, type: TransactionType) {
  if (type === "giving" || !place.projectId) return { projectId: null };
  const { projectId, costId } = place;
  if (type === "income") return { projectId, projectCostId: costId === NEW_COST ? null : costId };
  if (costId === null) return { error: "Choose what this payment was for on the project" };
  if (costId !== NEW_COST) return { projectId, projectCostId: costId };
  const name = place.newName.trim();
  return name
    ? { projectId, newProjectCost: { group: place.newGroup, name, vatMode: "none" as const } }
    : { error: "Name the new cost on the project" };
}
