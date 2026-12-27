/** The names a CSS module gives its classes, by those they have in the file. */
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>
  export default classes
}

/** A stylesheet that is only imported to be there. */
declare module '*.css'
