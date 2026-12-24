"use client";

import { GroupChoice } from "@/components/dashboard/projects/cost-dialog";
import { TextField } from "@/components/dashboard/projects/form-dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useApiQuery } from "@/hooks/use-api";
import { type ProjectPlace, NEW_COST } from "@/lib/project-place";
import { PROJECT_COST_GROUPS } from "@/lib/project-profit";
import { PROJECT_STATUS_LABELS } from "@/lib/project-text";
import type { ApiProject, ApiProjectSummary, TransactionType } from "@/types";

const NO_PROJECT = "__none__";
const CLIENT_PAID = "__client__";

/** Which project a payment is on and what it was for there. Shows nothing until a project exists. */
export function ProjectPlaceFields({
  place,
  type,
  onChange,
  optional = true,
}: {
  place: ProjectPlace;
  type: Exclude<TransactionType, "giving">;
  onChange: (place: ProjectPlace) => void;
  optional?: boolean;
}) {
  const { data } = useApiQuery<{ projects: ApiProjectSummary[] }>("/api/projects");
  const { data: chosen } = useApiQuery<{ project: ApiProject }>(place.projectId ? `/api/projects/${place.projectId}` : null);
  // A refund or a late bill can still arrive once a project is finished or cancelled.
  const projects = data?.projects ?? [];
  if (projects.length === 0) return null;
  const costs = chosen?.project.id === place.projectId ? chosen?.project.costs ?? [] : [];
  const income = type === "income";

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="payment-project">Project{optional ? " (optional)" : ""}</Label>
        <Select
          value={place.projectId ?? NO_PROJECT}
          onValueChange={(value) => onChange({ ...place, projectId: value === NO_PROJECT ? null : value, costId: null })}
        >
          <SelectTrigger id="payment-project"><SelectValue /></SelectTrigger>
          <SelectContent>
            {optional && <SelectItem value={NO_PROJECT}>Not on a project</SelectItem>}
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}{project.status !== "active" && ` (${PROJECT_STATUS_LABELS[project.status].toLowerCase()})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {optional && place.projectId && (
          <p className="text-xs text-muted-foreground">The client comes from the project.</p>
        )}
      </div>
      {place.projectId && (
        <div className="space-y-2">
          <Label htmlFor="payment-project-cost">What it was for</Label>
          <Select
            value={place.costId ?? (income ? CLIENT_PAID : "")}
            onValueChange={(value) => onChange({ ...place, costId: value === CLIENT_PAID ? null : value })}
          >
            <SelectTrigger id="payment-project-cost"><SelectValue placeholder="Choose one" /></SelectTrigger>
            <SelectContent>
              {income && <SelectItem value={CLIENT_PAID}>The client paid you</SelectItem>}
              {costs.map((cost) => (
                <SelectItem key={cost.id} value={cost.id}>
                  {income ? "Refund of" : PROJECT_COST_GROUPS.find((group) => group.id === cost.group)!.label}: {cost.name}
                </SelectItem>
              ))}
              {!income && <SelectItem value={NEW_COST}>Something new</SelectItem>}
            </SelectContent>
          </Select>
        </div>
      )}
      {place.projectId && place.costId === NEW_COST && !income && (
        <>
          <GroupChoice value={place.newGroup} onChange={(newGroup) => onChange({ ...place, newGroup })} />
          <TextField
            label="Name this cost"
            value={place.newName}
            onChange={(newName) => onChange({ ...place, newName })}
            maxLength={120}
          />
        </>
      )}
    </div>
  );
}
