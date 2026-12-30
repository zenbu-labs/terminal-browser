const outcome = decodeURIComponent(location.search.slice(1));
document.getElementById("outcome").textContent = outcome;
document.title = `outcome: ${outcome}`;
