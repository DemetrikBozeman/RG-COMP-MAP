// Which listing images are real property photos. Shared by the server (buyer exports) and the client (drawer, quick
// view, internal report), so every surface agrees. Plain ESM, no dependencies.
//
// Some third-party listings carry the listing company's logo in place of a property photo. A logo is not a photo of
// the property, and in a buyer copy it would name the competitor, so it is dropped everywhere and the property shows
// the neutral "No property photo available" placeholder instead. Real photos are never touched.

/** Images known not to be property photos, by their media id on the listing-photo host. */
export const NOT_PROPERTY_PHOTOS = [
  // Atlas company logo, used by Atlas listings that had no photos (found by matching every gallery image, 2026-12-22).
  { media: '80806b_cc86ab4a49574476b861f3b184f78b68~mv2.png', what: 'Listing company logo (Atlas)' },
];
export const NO_PHOTO_TEXT = 'No property photo available';

const blocked = new Set(NOT_PROPERTY_PHOTOS.map((x) => x.media));
/** The media id of a listing-photo URL (with or without a size suffix), or null. */
export const mediaId = (u) => { const m = /static\.wixstatic\.com\/media\/([^/?#]+)/.exec(String(u ?? '')); return m ? m[1] : null; };
export const isPropertyPhoto = (u) => typeof u === 'string' && u !== '' && !blocked.has(mediaId(u) ?? '');
/** A gallery with logos and blanks removed (order kept). */
export const propertyPhotos = (list) => (Array.isArray(list) ? list.filter(isPropertyPhoto) : []);
