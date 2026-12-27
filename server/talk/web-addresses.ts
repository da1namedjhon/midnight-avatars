/**
 * Which pages the talking model may open.
 *
 * It knows the talk, and a page it has read can ask it to put some of that into the next address it opens. So an address is opened only when nobody can
 * have put anything into it: one that a search has returned, to the letter, or one on a site that the user has named, without a query. Whoever speaks
 * of the file `readme.md` or of the mail address `ben@pc.example` has named no site, though there may be one of that name.
 * The search returns its addresses beside the text that the model reads ({@link WebAddresses.read}). What a page says is in no part of that, so
 * no page can add one.
 *
 * Nothing on this PC or in the home network is opened, whoever has named it: a page could have the model press a button of a router. A name can
 * lead there as well, so it is looked up. The page is waited for anyway, and Claude Code finds the answer in the memory of the system then.
 * That the answer is another one a moment later cannot be noticed here.
 *
 * @module talk/web-addresses
 */

import dns from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { record, text } from './worker-text.ts'

/** Most addresses and most sites kept; the oldest give way. */
const MAX_FOUND = 1000
const MAX_NAMED = 200
/** Most searches of which the answer is waited for. */
const MAX_SEARCHES = 50
/** How long a name may take to be looked up, in ms. One that takes longer is not opened. */
const LOOKUP_MS = 1000

/** Everything that is not out on the internet, as far as an address shows it. What stands for an IPv4 address in IPv6 is checked as that. */
const NOT_PUBLIC = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) NOT_PUBLIC.addSubnet(net, bits, 'ipv4')
/** Of IPv6 only this is out there, but for the parts that are for examples or lead to an IPv4 address. */
const PUBLIC_IPV6 = new BlockList()
PUBLIC_IPV6.addSubnet('2000::', 3, 'ipv6')
const OTHER_IPV6 = new BlockList()
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) OTHER_IPV6.addSubnet(net, bits, 'ipv6')

/** Names that no server on the internet has. */
const HOME_NAMES = /(?:^|\.)(?:localhost|local|localdomain|lan|home|internal|intranet|private|corp|home\.arpa|test|invalid|onion)$/

/** The networks that this PC is in. Of IPv6 every device at home has a public address. */
function ownNetworks(): BlockList {
  const own = new BlockList()
  for (const { address, cidr, family } of Object.values(networkInterfaces()).flatMap(one => one ?? [])) {
    const bits = Number(cidr?.split('/')[1])
    if (Number.isInteger(bits)) own.addSubnet(address, bits, family === 'IPv6' ? 'ipv6' : 'ipv4')
  }
  return own
}

/** Whether an IP address is this PC, in the home network, or anything else but a server on the internet. */
function isNear(address: string): boolean {
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4'
  if (NOT_PUBLIC.check(address, family) || ownNetworks().check(address, family)) return true
  return family === 'ipv6' && (!PUBLIC_IPV6.check(address, family) || OTHER_IPV6.check(address, family))
}

/** Where a name leads, or nothing when that is not known in time. */
async function lookedUp(name: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<string[]>((resolve) => { timer = setTimeout(() => { resolve([]) }, LOOKUP_MS) })
  try {
    return await Promise.race([dns.promises.lookup(name, { all: true }).then(found => found.map(({ address }) => address), () => []), late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Whether a host is out on the internet.
 * @param hostname - as `URL` gives it, which has written an address in any other form as an ordinary one.
 * @returns false for this PC, for the home network, and for a name of which it is not known where it leads.
 */
async function isPublic(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host) !== 0) return !isNear(host)
  if (!host.includes('.') || HOME_NAMES.test(host)) return false
  const addresses = await lookedUp(host)
  return addresses.length > 0 && !addresses.some(isNear)
}

/** A site, whether or not it is called with `www`. */
const siteOf = (hostname: string): string => hostname.replace(/\.$/, '').replace(/^www\./, '')

/** The longest name there can be. */
const MAX_NAME = 253
/** What looks like the name of a site in what the user says. */
const SITE = /(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*\p{L}/gu

/** Endings of files that sites have as well. Those that are mostly sites, such as `.app` and `.io`, are not here. */
const FILE_ENDING = /\.(?:bat|bin|cfg|conf|cpp|cs|css|csv|docx?|env|exe|gif|html?|ini|java|jpe?g|js|json|jsx|kt|lock|log|lua|md|mjs|mov|mp[34]|pdf|php|png|ps1|py|rb|rs|sh|sql|svg|tf|toml|tsx?|txt|wav|xlsx?|xml|ya?ml|zip)$/
/** The beginning of a web address, up to its first slash. */
const SCHEME = /(?<![\p{L}\p{N}])https?:$/u

/** The sites in one word of what the user says. After `www.` or `https://` it is one in any case. */
function sitesIn(word: string): string[] {
  return word.split('/').flatMap((part, at, parts) => part.length > MAX_NAME ? [] : [...part.matchAll(SITE)].flatMap(({ index, 0: name }) => {
    const isAddress = name.startsWith('www.') || (at === 2 && SCHEME.test(parts[0] ?? ''))
    const isOfMail = part[index - 1] === '@' || part[index + name.length] === '@'
    return isAddress || !(isOfMail || FILE_ENDING.test(name)) ? [name] : []
  }))
}

/** Add to a set that does not grow over a size. */
function keep(set: Set<string>, value: string, most: number): void {
  set.delete(value)
  set.add(value)
  for (const oldest of set) {
    if (set.size <= most) break
    set.delete(oldest)
  }
}

/** The addresses that may be opened in one talk, by whichever avatar. */
export class WebAddresses {
  /** The calls of the search that have not come back. */
  private readonly searches = new Set<string>()
  private readonly found = new Set<string>()
  private readonly named = new Set<string>()

  /**
   * The user has said something, in which they may name a site: "example.com", or "example dot com" as speech recognition may write it. See {@link sitesIn}.
   * @param words - what they said.
   */
  heard(words: string): void {
    const names = words.toLowerCase().replace(/\s+dot\s+/g, '.').split(/\s+/).flatMap(sitesIn)
    for (const name of names) {
      if (URL.canParse(`http://${name}`)) keep(this.named, siteOf(new URL(`http://${name}`).hostname), MAX_NAMED)
    }
  }

  /**
   * The model calls a tool.
   * @param call - the `tool_use` block. Only of a search the result counts.
   */
  calls(call: Record<string, unknown>): void {
    const id = text(call['id'])
    if (call['name'] === 'WebSearch' && id !== undefined) keep(this.searches, id, MAX_SEARCHES)
  }

  /**
   * Take the addresses out of the result of a search.
   * @param message - a `user` message of the CLI, which has what a tool returned in `tool_use_result`, apart from the text for the model.
   */
  read(message: Record<string, unknown>): void {
    const content = record(message['message'])['content']
    const isSearch = (Array.isArray(content) ? content : []).map(record).some(block => block['type'] === 'tool_result' && this.searches.delete(text(block['tool_use_id']) ?? ''))
    const { results } = record(message['tool_use_result'])
    if (!isSearch || !Array.isArray(results)) return
    for (const hits of results.map(result => record(result)['content'])) {
      for (const hit of Array.isArray(hits) ? hits : []) {
        const url = text(record(hit)['url'])
        if (url !== undefined && URL.canParse(url)) keep(this.found, new URL(url).href, MAX_FOUND)
      }
    }
  }

  /**
   * Whether the model may open an address.
   * @param url - the address as it wrote it.
   * @returns the address to open, or undefined when it may not.
   */
  async allowed(url: unknown): Promise<string | undefined> {
    if (typeof url !== 'string' || !URL.canParse(url)) return undefined
    const { href, protocol, username, password, hostname, port } = new URL(url)
    if (!/^https?:$/.test(protocol) || username !== '' || password !== '') return undefined
    const isOnNamedSite = this.named.has(siteOf(hostname)) && port === '' && !/[?#]/.test(url)
    return (this.found.has(href) || isOnNamedSite) && await isPublic(hostname) ? href : undefined
  }
}
