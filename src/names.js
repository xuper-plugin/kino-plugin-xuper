// names.js — Spanish names for the English labels the TeleLatino home and the portal publish (pure, no `kino`).
// Copied from Oleada TV (src/catalog.js): the same JSON feeds both plugins.
const GENRE_ES = {
  Action: "Acción", Drama: "Drama", Adventure: "Aventura", Crime: "Crimen", "Sci-Fi": "Ciencia ficción",
  Cartoon: "Animados", Comedy: "Comedia", Horror: "Terror", Romance: "Romance", Thriller: "Suspenso",
  Documentary: "Documental", Animation: "Animación", Family: "Familia", Fantasy: "Fantasía", War: "Guerra",
  Western: "Western", Mystery: "Misterio", Music: "Música", History: "Historia", Biography: "Biografía",
  Sport: "Deporte", Musical: "Musical", News: "Noticias", Reality: "Reality", Kids: "Infantil",
};
export const genreEs = (en) => GENRE_ES[en] || en;
// Rows that arrive in English (name == its English alias); anything unknown stays as it comes.
const ROW_ES = { all: "Todo", todos: "Todo", "body horror": "Terror corporal", "deep sea survival": "Supervivencia en el mar", "trailer highlight": "Tráiler destacado", "turkey series": "Series turcas", "classic animation": "Animación clásica", "animation film": "Película de animación", "animation series": "Serie de animación" };
export const rowNameEs = (n) => ROW_ES[String(n).trim().toLowerCase()] || GENRE_ES[String(n).trim()] || n;
