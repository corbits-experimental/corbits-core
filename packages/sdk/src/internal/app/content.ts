import type { ContentBlock } from "@corbits-experimental/core-protocol";

/** An answer the model sees as it is: text, pictures and other blocks, in this order. */
export class Content {
  constructor(readonly blocks: readonly ContentBlock[]) {}
}
export const content = (blocks: readonly ContentBlock[]): Content =>
  new Content(blocks);
