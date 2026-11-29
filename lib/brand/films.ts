import films from "./films.json";

/**
 * Brand films (homepage film band). The files in public/brand/film/ and lib/brand/films.json are generated from the
 * owner's masters by scripts/build-brand-film.py: muted, 720p, WebM + MP4, a 16:9 and a 4:5 crop, poster stills, with
 * content-hashed names (cached immutable — next.config.ts). A film with text burned into the frame is built 16:9 only
 * (`--shapes 16x9`): no phone crop, every screen gets the whole frame.
 */
export interface FilmFile {
  src: string;
  bytes: number;
}

export interface FilmShape {
  width: number;
  height: number;
  webm: FilmFile;
  mp4: FilmFile;
  poster: FilmFile;
}

export interface Film {
  /** Length of the film (for the size budget per second). */
  seconds: number;
  /** Has a soundtrack (built with `--audio`): the player shows a "Sound on" button. Starts muted. */
  audio?: boolean;
  /** Desktop and tablet (≥ 768 px); every screen when there is no 4:5 crop. */
  "16x9": FilmShape;
  /** Phones: centre crop. Absent for films that must not be cropped. */
  "4x5"?: FilmShape;
  /** Wide screens (FILM_WIDE_MEDIA), from the film's own 21:9 master — fills the width with nothing cropped. */
  "21x9"?: FilmShape;
}

/**
 * When the 21:9 version is shown: a full-width 16:9 film would be taller than 90 % of the screen (width/height > 1.6),
 * i.e. most laptop and desktop windows. Same query as the `film-wide:` variant in app/globals.css.
 */
export const FILM_WIDE_MEDIA = "(min-aspect-ratio: 8/5)";

const FILMS: Record<string, Film> = films as Record<string, Film>;

export const FILM_IDS = Object.keys(FILMS);

export function getFilm(id: string): Film | null {
  return Object.hasOwn(FILMS, id) ? FILMS[id] : null;
}
