export interface Holding { chain: string; symbol: string; raw: bigint; decimals: number; priceId: string; contract: string | null }
export interface Movement { direction: "in" | "out"; amount: string; symbol: string }
export interface Activity {
  chain: string; id: string; time: string | null; status: "ok" | "failed" | "pending"; action: string | null;
  movements: Movement[]; fee: string | null; url: string;
  /** Transfers of tokens nobody has reviewed. Usually spam, so they are counted, never named. */
  unlisted: number;
}
