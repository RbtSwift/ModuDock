/*
 * Pad2PS Dock (Beta Zorin) — codificador de QR Code em JavaScript puro.
 *
 * Sem serviço externo e sem dependência: o módulo QR precisa desenhar o código
 * localmente (St.DrawingArea + Cairo), então a matriz é montada aqui.
 *
 * Escopo: modo byte (UTF-8), correção de erro L, versões 1 a 6 — de 17 a 41
 * módulos, o suficiente para ~130 caracteres, que cobre qualquer link curto.
 * A escolha da máscara segue as quatro regras de penalidade da ISO/IEC 18004.
 */

const DATA_CODEWORDS = [19, 34, 55, 80, 108, 136] // versões 1..6
const ECC_CODEWORDS_PER_BLOCK = [7, 10, 15, 20, 26, 18]
const NUM_BLOCKS = [1, 1, 1, 1, 1, 2]
const ALIGNMENT_POSITIONS = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]]

const ECC_FORMAT_BITS_L = 1 // 01 = nível L

const MAX_TEXT_LENGTH = DATA_CODEWORDS[DATA_CODEWORDS.length - 1] - 2

export class QrError extends Error {}

function bitLength(value) {
  let length = 0
  while (value !== 0) {
    length++
    value >>>= 1
  }
  return length
}

/* Multiplicação de polinômios em GF(2^8) com o polinômio primitivo 0x11D. */
function gfMultiply(x, y) {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ (((z >>> 7) & 1) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z & 0xff
}

function rsGeneratorPoly(degree) {
  const result = new Uint8Array(degree)
  result[degree - 1] = 1
  let root = 1

  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j], root)
      if (j + 1 < degree) result[j] ^= result[j + 1]
    }
    root = gfMultiply(root, 0x02)
  }

  return result
}

function rsRemainder(data, generator) {
  const result = new Uint8Array(generator.length)

  for (const byte of data) {
    const factor = byte ^ result[0]
    result.copyWithin(0, 1)
    result[result.length - 1] = 0
    for (let i = 0; i < result.length; i++)
      result[i] ^= gfMultiply(generator[i], factor)
  }

  return result
}

function chooseVersion(byteLength) {
  for (let i = 0; i < DATA_CODEWORDS.length; i++) {
    if (byteLength <= DATA_CODEWORDS[i] - 2) return i + 1
  }

  throw new QrError(
    `Texto longo demais para o QR Code (máximo ${MAX_TEXT_LENGTH} caracteres).`,
  )
}

function buildBitStream(bytes, version) {
  const bits = []
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }

  push(0b0100, 4) // modo byte
  push(bytes.length, 8) // contagem: 8 bits nas versões 1..9
  for (const byte of bytes) push(byte, 8)

  const capacity = DATA_CODEWORDS[version - 1] * 8
  const terminator = Math.min(4, capacity - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }

  const pad = [0xec, 0x11]
  for (let i = 0; codewords.length < DATA_CODEWORDS[version - 1]; i++)
    codewords.push(pad[i % 2])

  return codewords
}

function addEccAndInterleave(data, version) {
  const blocks = NUM_BLOCKS[version - 1]
  const eccLength = ECC_CODEWORDS_PER_BLOCK[version - 1]
  const rawCodewords = Math.floor(DATA_CODEWORDS[version - 1] / blocks) + eccLength
  const dataLength = rawCodewords - eccLength
  const generator = rsGeneratorPoly(eccLength)

  const dataBlocks = []
  const eccBlocks = []
  for (let i = 0; i < blocks; i++) {
    const block = data.slice(i * dataLength, (i + 1) * dataLength)
    dataBlocks.push(block)
    eccBlocks.push(rsRemainder(block, generator))
  }

  const result = []
  for (let i = 0; i < dataLength; i++) {
    for (const block of dataBlocks) result.push(block[i])
  }
  for (let i = 0; i < eccLength; i++) {
    for (const block of eccBlocks) result.push(block[i])
  }

  return result
}

function formatBits(mask) {
  const data = (ECC_FORMAT_BITS_L << 3) | mask
  let remainder = data << 10
  while (bitLength(remainder) - 11 >= 0)
    remainder ^= 0x537 << (bitLength(remainder) - 11)
  return ((data << 10) | remainder) ^ 0x5412
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    default: throw new QrError(`Máscara inválida: ${mask}`)
  }
}

class Matrix {
  constructor(size) {
    this.size = size
    this.modules = Array.from({ length: size }, () => new Array(size).fill(false))
    this.functionModules = Array.from({ length: size }, () => new Array(size).fill(false))
  }

  setFunction(x, y, dark) {
    this.modules[y][x] = dark
    this.functionModules[y][x] = true
  }

  get(x, y) {
    return this.modules[y][x]
  }
}

function drawFinder(matrix, cx, cy) {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx
      const y = cy + dy
      if (x < 0 || y < 0 || x >= matrix.size || y >= matrix.size) continue
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      matrix.setFunction(x, y, distance !== 2 && distance !== 4)
    }
  }
}

function drawAlignment(matrix, cx, cy) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++)
      matrix.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  }
}

function drawFunctionPatterns(matrix, version) {
  const { size } = matrix

  for (let i = 0; i < size; i++) {
    matrix.setFunction(6, i, i % 2 === 0)
    matrix.setFunction(i, 6, i % 2 === 0)
  }

  drawFinder(matrix, 3, 3)
  drawFinder(matrix, size - 4, 3)
  drawFinder(matrix, 3, size - 4)

  const positions = ALIGNMENT_POSITIONS[version - 1]
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      const corner =
        (i === 0 && j === 0) ||
        (i === 0 && j === positions.length - 1) ||
        (i === positions.length - 1 && j === 0)
      if (!corner) drawAlignment(matrix, positions[i], positions[j])
    }
  }

  // área reservada da informação de formato (preenchida por drawFormatBits)
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      matrix.setFunction(8, i, false)
      matrix.setFunction(i, 8, false)
    }
  }
  matrix.setFunction(8, 8, false)
}

function drawFormatBits(matrix, mask) {
  const { size } = matrix
  const bits = formatBits(mask)
  const bit = (index) => ((bits >>> index) & 1) !== 0

  for (let i = 0; i <= 5; i++) matrix.setFunction(8, i, bit(i))
  matrix.setFunction(8, 7, bit(6))
  matrix.setFunction(8, 8, bit(7))
  matrix.setFunction(7, 8, bit(8))
  for (let i = 9; i < 15; i++) matrix.setFunction(14 - i, 8, bit(i))

  for (let i = 0; i < 8; i++) matrix.setFunction(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) matrix.setFunction(8, size - 15 + i, bit(i))
  matrix.setFunction(8, size - 8, true) // módulo escuro fixo
}

function drawCodewords(matrix, codewords) {
  const { size } = matrix
  let index = 0

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vertical : vertical
        if (matrix.functionModules[y][x]) continue
        if (index < codewords.length * 8) {
          matrix.modules[y][x] =
            ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0
          index++
        }
      }
    }
  }
}

function applyMask(matrix, mask) {
  const { size } = matrix
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (matrix.functionModules[y][x]) continue
      if (maskBit(mask, x, y)) matrix.modules[y][x] = !matrix.modules[y][x]
    }
  }
}

function penaltyScore(matrix) {
  const { size, modules } = matrix
  let penalty = 0

  const runs = (getter) => {
    for (let a = 0; a < size; a++) {
      let runColor = getter(a, 0)
      let runLength = 1
      for (let b = 1; b < size; b++) {
        const color = getter(a, b)
        if (color === runColor) {
          runLength++
          if (runLength === 5) penalty += 3
          else if (runLength > 5) penalty++
        } else {
          runColor = color
          runLength = 1
        }
      }
    }
  }

  runs((row, col) => modules[row][col])
  runs((col, row) => modules[row][col])

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y][x]
      if (
        color === modules[y][x + 1] &&
        color === modules[y + 1][x] &&
        color === modules[y + 1][x + 1]
      )
        penalty += 3
    }
  }

  const finderLike = [true, false, true, true, true, false, true]
  const checkPattern = (getter, start, length) => {
    for (let i = 0; i + 7 <= length; i++) {
      let match = true
      for (let j = 0; j < 7; j++) {
        if (getter(start, i + j) !== finderLike[j]) {
          match = false
          break
        }
      }
      if (!match) continue

      let beforeLight = true
      for (let j = i - 4; j < i && beforeLight; j++)
        if (j >= 0 && getter(start, j)) beforeLight = false
      let afterLight = true
      for (let j = i + 7; j < i + 11 && afterLight; j++)
        if (j < length && getter(start, j)) afterLight = false
      if (beforeLight || afterLight) penalty += 40
    }
  }

  for (let row = 0; row < size; row++)
    checkPattern((r, c) => modules[r][c], row, size)
  for (let col = 0; col < size; col++)
    checkPattern((c, r) => modules[r][c], col, size)

  let dark = 0
  for (const row of modules) for (const value of row) if (value) dark++
  const total = size * size
  const ratio = Math.abs((dark * 100) / total - 50)
  penalty += Math.floor(ratio / 5) * 10

  return penalty
}

/**
 * Codifica um texto em uma matriz de QR Code.
 * @param {string} text
 * @param {{mask?: number}} options
 * @returns {{size: number, version: number, mask: number,
 *            modules: boolean[][], isDark: (x: number, y: number) => boolean}}
 */
export function encodeQr(text, options = {}) {
  const value = String(text ?? '').trim()
  if (!value) throw new QrError('Nada para codificar.')

  const bytes = new TextEncoder().encode(value)
  const version = chooseVersion(bytes.length)
  const codewords = addEccAndInterleave(buildBitStream(bytes, version), version)
  const size = version * 4 + 17

  const candidates = []
  const masks = options.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [options.mask]

  for (const mask of masks) {
    const matrix = new Matrix(size)
    drawFunctionPatterns(matrix, version)
    drawFormatBits(matrix, mask)
    drawCodewords(matrix, codewords)
    applyMask(matrix, mask)
    candidates.push({ matrix, mask, score: penaltyScore(matrix) })
  }

  candidates.sort((a, b) => a.score - b.score)
  const best = candidates[0]

  return {
    size,
    version,
    mask: best.mask,
    modules: best.matrix.modules,
    isDark: (x, y) => best.matrix.modules[y][x],
  }
}

export const QR_MAX_TEXT_LENGTH = MAX_TEXT_LENGTH
