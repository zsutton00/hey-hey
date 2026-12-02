/** Decorative fine-line molecule behind the hero, shared by both renderers. */
export const landingMoleculeMarkup = [
  "bond bond--r",
  "atom atom--o",
  "bond bond--l",
  "atom atom--h atom--l",
  "atom atom--h atom--r",
]
  .map(
    (part) =>
      `<span class="${part
        .split(" ")
        .map((name) => `landing-molecule__${name}`)
        .join(" ")}"></span>`,
  )
  .join("");
