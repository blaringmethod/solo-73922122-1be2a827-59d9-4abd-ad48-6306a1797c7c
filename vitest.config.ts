import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 子进程 fork 池在部分受限容器里会被拒绝 kill，改用单线程线程池
    pool: 'threads',
    poolOptions: { threads: { singleThread: true } },
    fileParallelism: false,
  },
});
