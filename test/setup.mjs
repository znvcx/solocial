// Les tests n'appellent jamais le vrai catalogue des tarifs.
process.env.PRICES_URL ??= '';
