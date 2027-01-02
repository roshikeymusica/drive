import { NOBODY, cleanName } from '../net/wire';

const NAME = 'drive.name';
const ID = 'drive.id';

/** 지난번에 쓴 이름. 없으면 빈 글자 */
export function loadName(): string {
  try {
    return cleanName(localStorage.getItem(NAME) ?? '').replace(NOBODY, '');
  } catch {
    return '';
  }
}

/** 다듬은 이름을 돌려주고 이 브라우저에 저장한다 */
export function saveName(raw: string): string {
  const name = cleanName(raw);
  try {
    localStorage.setItem(NAME, name === NOBODY ? '' : name);
  } catch { /* 저장 못 해도 게임은 된다 */ }
  return name;
}

let made = '';
/** 이 브라우저마다 하나씩 만드는 무작위 값. 비밀번호를 여러 번 틀린 사람을 잠시 막을 때 쓴다 */
export function browserId(): string {
  try {
    made ||= localStorage.getItem(ID) ?? '';
  } catch { /* 저장소를 못 쓰면 열려 있는 동안만 쓴다 */ }
  if (!/^[0-9a-f]{32}$/.test(made)) {
    made = [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join('');
    try {
      localStorage.setItem(ID, made);
    } catch { /* 위와 같다 */ }
  }
  return made;
}
