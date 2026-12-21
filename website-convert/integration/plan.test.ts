import { test, describe, beforeEach } from "bun:test";
import { $ } from "bun"
import { run } from ".."
// test("test on mvk website", async () => {
//   // await run({
//   //   project: `${import.meta.dir}/fixtures`,
//   //   url: "https://www.mvk.edu.in",
//   //   project: "mvk",
//   // });
// }, 0);

// test("test planning on very small project", async () => {
//   $.cwd(import.meta.dir);
//   const db = "mvk.db"
//   await $`cp rag-seed.db ${db}`;
//   await run({
//     project: "mvk",
//     projectsBase: `${import.meta.dir}/fixtures`,
//     url: "https://www.mvk.edu.in",
//     db: `${import.meta.dir}/${db}`
//   });
//   await $`rm ${db}`;
// }, 0);
test("test planning on very small project", async () => {
  $.cwd(import.meta.dir);
  const db = "tuesday.db"
  await $`cp rag-seed.db ${db}`;
  try { await $`rm ${import.meta.dir}/fixtures/tuesday/target` }
  catch (e) {

  }
  await run({
    project: "tuesday",
    projectsBase: `${import.meta.dir}/fixtures`,
    url: "https://isittuesday.org",
    db: `${import.meta.dir}/${db}`
  });
  await $`rm ${db}`;
}, 0);
// test("test planning on very small project", async () => {
//   $.cwd(import.meta.dir);
//   const db = "leer.db"
//   await $`cp rag-seed.db ${db}`;
//   await run({
//     project: "leer",
//     projectsBase: `${import.meta.dir}/fixtures`,
//     url: "https://leerob.com/",
//     db: `${import.meta.dir}/${db}`
//   });
//   await $`rm ${db}`;
// }, 0);
