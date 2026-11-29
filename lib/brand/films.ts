import films from "./films.json";

/**
 * Brand films (homepage film band). The files in public/brand/film/ and lib/brand/films.json are generated from the
 * owner's masters by scripts/build-brand-film.py: muted, 720p, WebM + MP4, a 16:9 and a 4:5 crop, poster stills, with
 * content-hashed names (cached immutable — next.config.ts).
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
  /** Desktop and tablet (≥ 768 px). */
  "16x9": FilmShape;
  /** Phones: centre crop. */
  "4x5": FilmShape;
}

const FILMS: Record<string, Film> = films;

export const FILM_IDS = Object.keys(FILMS);

export function getFilm(id: string): Film | null {
  return Object.hasOwn(FILMS, id) ? FILMS[id] : null;
}
