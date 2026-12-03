export function render(table, rows, empty, width) {
  const output = document.createDocumentFragment();
  for (const row of rows) {
    const line = output.appendChild(document.createElement("tr"));
    for (const value of row) {
      const cell = line.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? "—";
    }
  }
  if (!rows.length) {
    const cell = output.appendChild(document.createElement("tr")).insertCell();
    cell.colSpan = width;
    cell.textContent = empty;
  }
  table.replaceChildren(output);
}
