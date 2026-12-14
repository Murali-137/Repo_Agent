import { createFileRoute } from "@tanstack/react-router";
import { Workspace } from "@/components/repo/Workspace";

function ProjectWorkspaceRoute() {
  const { projectId } = Route.useParams();
  return <Workspace projectId={projectId} />;
}

export const Route = createFileRoute("/projects/$projectId")({
  ssr: false,
  head: () => ({
    meta: [{ title: "Workspace — Repo Agent" }],
  }),
  component: ProjectWorkspaceRoute,
});
