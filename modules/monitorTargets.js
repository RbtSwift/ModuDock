/*
 * ModuDock — Em quais monitores um módulo aparece.
 *
 * Regra única usada pelo gerenciador e testável sem o Shell: o botão fixo do
 * Celular pede todos os monitores (`allMonitors`); os demais leem a chave
 * `<id>-monitor`, onde -1 é todos, 0 o primeiro, 1 o segundo… e um número que
 * não existe cai no primeiro monitor em vez de sumir da barra.
 */

/**
 * @param {Array<{index: number}>} entries painéis vivos, na ordem da dock
 * @param {object} options
 * @param {boolean} options.allMonitors módulo pede todos os monitores
 * @param {boolean} options.hasKey o schema tem a chave `<id>-monitor`
 * @param {number} options.choice valor da chave (-1 = todos)
 */
export function resolveMonitorTargets(entries, { allMonitors = false, hasKey = true, choice = 0 } = {}) {
  if (!entries.length) return []
  if (allMonitors) return entries
  if (!hasKey) return entries.slice(0, 1)
  if (choice < 0) return entries

  const match = entries.filter((entry) => entry.index === choice)
  return match.length ? match : entries.slice(0, 1)
}
