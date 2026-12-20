/**
 * Why a file could not be imported, as a code the interface puts into words.
 *
 * One list for the zip reader (`unzip.ts`) and the format (`importing.ts`), so
 * every refusal has a message in all seven catalogs and none is shown raw. A
 * record that fails its checks is not an error: it is skipped and listed
 * (`Skipped` in `importing.ts`). These are for a file that is not what it claims.
 */
export type ImportErrorCode =
  /** Over a size limit: the file, an entry, or everything inflated together. */
  | 'too-large'
  /** Not a zip at all. */
  | 'not-zip'
  /** A zip, but one this reader does not open: ZIP64, split, encrypted, or a method other than store and deflate. */
  | 'unsupported-zip'
  /** A zip whose structure, sizes or checksums do not add up. */
  | 'corrupt'
  /** More entries than any export would have. */
  | 'too-many-files'
  /** Text that is not valid UTF-8. */
  | 'not-text'
  /** A compressed zip, in a browser without `DecompressionStream('deflate-raw')`. */
  | 'no-inflate'
  /** `scriptura.json` that is not JSON. */
  | 'bad-json'
  /** JSON, but not a Scriptura backup (`format`). */
  | 'not-a-backup'
  /** A backup from a newer version of Scriptura than this one. */
  | 'newer-backup'
  /** Nothing in the files that import could use. */
  | 'nothing-to-import';

export class ImportError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    detail?: string
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ImportError';
  }
}
