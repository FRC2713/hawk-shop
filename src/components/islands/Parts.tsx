import { Workflow } from "./Workflow";
import type { ReleasePanelData } from "~/lib/releasePanel";
import { ReleasePanel } from "~/onshape_connector/ReleasePanel";
import type { PartsPageSearchParams } from "~/onshape_connector/utils/types";
export default function Parts({
  queryParams,
  initialData,
}: {
  queryParams: PartsPageSearchParams;
  initialData?: ReleasePanelData;
}) {
  return (
    <Workflow>
      <ReleasePanel scope={queryParams} initialData={initialData} />
    </Workflow>
  );
}
