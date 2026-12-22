/** The release panel's payloads, shared by its route and the browser. */
import type { ReleaseIssue } from "~/onshape_connector/utils/partEligibility";

export interface PanelPart {
  partId: string;
  name: string;
  partNumber: string | null;
  material: string | null;
  isHidden: boolean;
  /** Thumbnail proxy URL. Loading it can cost an Onshape call. */
  thumbnailUrl: string | null;
  issues: ReleaseIssue[];
  /** The newest card with this part number, from any version. */
  released: {
    cardId: string;
    status: string;
    versionName: string | null;
    /** It was released from the exact version on screen. */
    sameVersion: boolean;
  } | null;
  /** What the panel fills in. Empty `processIds` means the member must pick. */
  suggestion: { processIds: string[]; reason: string | null; quantity: number };
}

export interface ReleasePanelData {
  parts: PanelPart[];
  processes: { id: string; name: string }[];
  /** The project this document last released to, if it is still open. */
  projectId: string | null;
}

export interface ReleaseRequest {
  documentId: string;
  instanceType: string;
  instanceId: string;
  elementId: string;
  projectId: string;
  /** ISO `yyyy-MM-dd`. */
  dueDate?: string;
  parts: {
    partId: string;
    quantity: number;
    processIds: string[];
    /** The member knows this part number is already on the board. */
    again?: boolean;
  }[];
}

export interface ReleaseResponse {
  /** The version Hawk Shop cut, when the release came from a workspace. */
  createdVersion: { id: string; name: string } | null;
  results: { partId: string; cardId?: string; error?: string }[];
}
