export function enqueueForWorkspace<Session, Result>(
  workspaceId: string | undefined,
  enqueue: (action: (current: Session) => Promise<Result>) => Promise<Result>,
  action: (current: Session, workspaceId: string) => Promise<Result>,
): Promise<Result> {
  if (!workspaceId) return Promise.reject(new Error("Open a local workspace first."));
  return enqueue((current) => action(current, workspaceId));
}
