/** The buy list's payloads, shared by its server module, route and page. */

export const BUY_LIST_STATUSES = ["needed", "ordered", "received"] as const;
export type BuyListStatus = (typeof BUY_LIST_STATUSES)[number];

export interface BuyListItem {
  id: string;
  project: { id: string; name: string };
  name: string;
  part_number: string | null;
  vendor: string | null;
  /** The vendor's product page. */
  product_url: string | null;
  /** The part's page in Hawk CAD. */
  hawk_cad_url: string | null;
  quantity: number;
  notes: string | null;
  status: BuyListStatus;
  added_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewBuyListItem {
  project_id: string;
  name: string;
  quantity: number;
  part_number?: string | null;
  vendor?: string | null;
  product_url?: string | null;
  hawk_cad_url?: string | null;
  notes?: string | null;
}

export type BuyListChanges = Partial<NewBuyListItem> & {
  status?: BuyListStatus;
};
