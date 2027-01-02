/**
 * 화면이 가려진 동안에도 run 을 제때 부른다. 그만두는 함수를 돌려준다.
 * 가려진 탭의 타이머는 1초에 한 번으로 느려지지만, 일꾼(Worker)의 타이머와 일꾼이 보낸 말은 느려지지 않는다.
 * 폰처럼 탭을 통째로 멈추는 곳에서는 이것도 멈춘다.
 */
export function keepAwake(every: number, run: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${every})`], { type: 'text/javascript' }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = run;
    return () => worker.terminate();
  } catch {
    const timer = setInterval(run, every);
    return () => clearInterval(timer);
  }
}
