import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import App from '../../App';
import { GeneratorView } from '../GeneratorView';
import { MemoryStore } from '../../storage/db';

describe('React 视图渲染冒烟（SSR，不依赖浏览器 DOM）', () => {
  it('App 列表视图正常挂载并展示生成器入口', () => {
    const html = renderToString(<App />);
    expect(html).toContain('推箱工作台');
    expect(html).toContain('候选关卡生成器');
  });

  it('GeneratorView 正常挂载，含种子/门槛/预算参数与双策略入口', () => {
    const store = new MemoryStore();
    const html = renderToString(
      <GeneratorView
        store={store}
        onDone={() => undefined}
        showToast={() => undefined}
      />,
    );
    expect(html).toContain('候选关卡生成器');
    expect(html).toContain('生成参数');
    expect(html).toContain('倒推拉箱生成');
    expect(html).toContain('随机抽样生成');
    expect(html).toContain('同墙图双策略对照');
  });
});
