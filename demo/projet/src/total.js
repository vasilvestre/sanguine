'use strict';

// Les montants sont manipulés en centimes pour rester exacts.
function totalCentimes(articles) {
  return articles.reduce(
    (somme, { quantite, prix_unitaire }) =>
      somme + Math.round(prix_unitaire * 100) * quantite,
    0,
  );
}

function formaterEuros(centimes) {
  return (centimes / 100).toFixed(2).replace('.', ',') + ' €';
}

module.exports = { totalCentimes, formaterEuros };
