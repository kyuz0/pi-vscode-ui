export interface ComposerDraftImageView {
  id: string;
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  data: string;
  size: number;
}

export interface ComposerDraftContent {
  text: string;
  images: ComposerDraftImageView[];
}

export interface ComposerDraftView extends ComposerDraftContent {
  revision: number;
}

/** Revision-ordered draft checkpoint; omitted images retain the previous attachment checkpoint. */
export interface ComposerTextCheckpoint {
  revision: number;
  text: string;
  lastText?: string;
  seedId?: string;
  images?: ComposerDraftImageView[];
}

export interface ComposerTextRestoration {
  sessionId: string;
  checkpoint: ComposerTextCheckpoint;
  clearedRevision: number;
}

/** Recover before the latest draft without discarding whitespace or attachments. */
export function prependComposerDraftContent(current: ComposerDraftContent, recovered: ComposerDraftContent): ComposerDraftContent {
  return {
    text: [recovered.text, current.text].filter((text) => text.length > 0).join("\n\n"),
    images: [...recovered.images, ...current.images].map((image) => ({ ...image })),
  };
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraftView = {
  revision: 0,
  text: "",
  images: [],
};
