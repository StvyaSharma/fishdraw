/** How the specimen is shown. Kept tiny: the route's search validation imports it eagerly. */
export type View = 'watercolour' | 'engraved' | 'lines' | 'model';
export const views: readonly View[] = ['watercolour', 'engraved', 'lines', 'model'];
