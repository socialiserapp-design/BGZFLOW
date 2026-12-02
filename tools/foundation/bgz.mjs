#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runFoundationCli } from './cli.mjs';
import { runJevJudgmentCli } from './jev-judgment.mjs';
import { runBoardCli } from './board.mjs';
import { runOrchestratorLinterCli } from './orchestrator-linter.mjs';
import { runDispatchCli } from './orchestrator-dispatch.mjs';
import { runVerifyGatesCli } from './verify-gates.mjs';
import { runToolchainCli } from './toolchain-cli.mjs';
import { runAdrCli } from './adr.mjs';
import { runOrderCli } from './work-order.mjs';
import { runQualityCheckCli } from './quality-gate.mjs';
import { runSpecialistCli } from './specialists.mjs';
import { runTrackerServerCli } from './tracker-server.mjs';
import { runSurfaceCheckCli } from './surface-proof.mjs';
import { runHarvestTrainingCli } from './training-harvester.mjs';
import { runAuditCli } from './full-audit.mjs';
import { runLoopGuardCli } from './loop-guard.mjs';
const dir=path.dirname(fileURLToPath(import.meta.url));
const root=fs.existsSync(path.resolve(dir,'../skills'))?path.resolve(dir,'..'):path.resolve(dir,'../..');
const [command,...args]=process.argv.slice(2);
if(command==='--version')console.log(fs.readFileSync(path.join(root,'VERSION'),'utf8').trim());
else if(['route','catalog','context','learning'].includes(command)) {
  try {process.exitCode=await runFoundationCli([command,...args],{input:args.includes('--stdin')?fs.readFileSync(0,'utf8'):''});}
  catch {console.error('The requested operation could not complete. Use bgz --help and check local access.');process.exitCode=1;}
} else if(command==='board') {
  try {process.exitCode=runBoardCli(args,{input:args.includes('--stdin')?fs.readFileSync(0,'utf8'):undefined});}
  catch {console.error('Board command failed. Run bgz board render or check --cwd.');process.exitCode=1;}
} else if(command==='lint-orchestrator') {
  try {process.exitCode=runOrchestratorLinterCli(args);}
  catch {console.error('Orchestrator lint failed. Check --cwd and local permissions.');process.exitCode=1;}
} else if(command==='verify-gates') {
  try {process.exitCode=await runVerifyGatesCli(args);}
  catch {console.error('Verify-gates failed. Check flags, project config, and local permissions.');process.exitCode=1;}
} else if(command==='toolchain') {
  try {process.exitCode=await runToolchainCli(args);}
  catch {console.error('Toolchain command failed. Check flags and local access.');process.exitCode=1;}
} else if(command==='quality-check') {
  try {process.exitCode=await runQualityCheckCli(args);}
  catch {console.error('Quality check failed. Check flags and repository state.');process.exitCode=1;}
} else if(command==='specialist') {
  try {process.exitCode=runSpecialistCli(args);}
  catch {console.error('Specialist command failed. Check flags and skill coverage.');process.exitCode=1;}
} else if(command==='tracker-server') {
  try {process.exitCode=await runTrackerServerCli(args);}
  catch {console.error('Tracker server command failed. Check port availability and local permissions.');process.exitCode=1;}
} else if(command==='surface-check') {
  try {process.exitCode=await runSurfaceCheckCli(args);}
  catch {console.error('Surface check failed. Check --url, --cwd and browser availability.');process.exitCode=1;}
} else if(command==='harvest-training') {
  try {process.exitCode=runHarvestTrainingCli(args);}
  catch {console.error('Training harvest failed. Check --repos and local permissions.');process.exitCode=1;}
} else if(command==='audit') {
  try {process.exitCode=await runAuditCli(args,{input:args.includes('--stdin')?fs.readFileSync(0,'utf8'):''});}
  catch(error) {console.error('Audit command failed: '+(error?.message||'unknown error')+'. Run bgz audit --help.');process.exitCode=1;}
} else if(command==='loop-guard') {
  try {process.exitCode=runLoopGuardCli(args);}
  catch(error) {console.error('Loop guard failed: '+(error?.message||'unknown error')+'. Run bgz loop-guard --help.');process.exitCode=1;}
} else if(command==='adr') {
  try {process.exitCode=runAdrCli(args);}
  catch {console.error('ADR command failed. Check flags, --cwd and local permissions.');process.exitCode=1;}
} else if(['dispatch','route-worker','cleanup-worktree','sweep-temp'].includes(command)) {
  try {process.exitCode=await runDispatchCli(command,args);}
  catch {console.error('Orchestrator dispatch/cleanup failed. Check flags and local access.');process.exitCode=1;}
} else if(command==='order') {
  try { process.exitCode=await runOrderCli(args); }
  catch { console.error('Order command failed. Check flags, --order and --cwd.'); process.exitCode=1; }
} else if(command==='judge') {
  try {process.exitCode=await runJevJudgmentCli(args,{input:args.includes('--stdin')?fs.readFileSync(0,'utf8'):''});}
  catch {console.error('Jev judgment could not complete. Continue with the main agent and original evidence.');process.exitCode=1;}
} else if(command==='jev') {
  // On-demand selection uses the same supported SDK as automatic routing.
  try {process.exitCode=await runFoundationCli(['route',...args],{input:args.includes('--stdin')?fs.readFileSync(0,'utf8'):''});}
  catch {console.error('Jev selection could not complete. The main agent can choose from bgz catalog.');process.exitCode=1;}
} else if(command==='mail'||command==='engine') {
  const target=command==='mail'?'bg-mail/bg-mail.mjs':'engine/cli.mjs';
  const run=spawnSync(process.execPath,[path.join(root,'tools',target),...args],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
} else {
  console.log('BGZFLOW: choose relevant methods, preserve intent and verify real outcomes.\n\nCommands: catalog, route, context, learning, jev (selection compatibility alias), judge (all Jev question types), dispatch, route-worker, cleanup-worktree, sweep-temp, board, adr, lint-orchestrator, verify-gates, toolchain, quality-check, specialist, audit, loop-guard, tracker-server, surface-check, mail, engine.\nUse bgz route --help for selection or bgz judge --help for judgments.\n\nThe old receipt, clarity-score, council and stop-gate commands are retired.\nNormal work does not require completing any BGZFLOW paperwork.');
  if(command&&!['--help','help'].includes(command))process.exitCode=2;
}
