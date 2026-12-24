import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {projectLocalEnvironment,localDataDir,localWorkerReady} from './project-local-env.mjs';
import {devIdentityEnvironment,DEV_OIDC_CLIENT,DEV_OIDC_CALLBACK} from './project-local-sso.mjs';
describe('isolated project backend',()=>{
  it('accepts only a live worker heartbeat and reconciliation from this startup',()=>{
    assert.equal(localWorkerReady({heartbeat:10000,reconciled:10000},9000,true,11000),true);
    assert.equal(localWorkerReady({heartbeat:8000,reconciled:8000},9000,true,11000),false);
    assert.equal(localWorkerReady({heartbeat:10000,reconciled:10000},9000,false,11000),false);
    assert.equal(localWorkerReady({heartbeat:'10000',reconciled:10000},9000,true,11000),false);
    assert.equal(localWorkerReady({heartbeat:100000,reconciled:10000},9000,true,11000),false);
    assert.equal(localWorkerReady({heartbeat:10000,reconciled:100000},9000,true,11000),false);
    assert.equal(localWorkerReady({heartbeat:10000,reconciled:10000},9000,true,400000),false);
  });
  it('dedicated Dev identity overrides the local password baseline, keeping OIDC account creation open',()=>{
    const merged={...projectLocalEnvironment({PATH:'tools'}),...devIdentityEnvironment({client_id:DEV_OIDC_CLIENT,client_secret:'test-only-not-a-real-credential-12345',redirect_uris:[DEV_OIDC_CALLBACK]})};
    assert.equal(merged.AUTH_PASSWORD_ENABLED,'false');assert.equal(merged.MYCELLIOS_SSO_ENABLED,'true');
    assert.equal(merged.SIGNUPS_ENABLED,'true');assert.equal(merged.SIGNUP_ALLOWLIST,'');
  });
  it('drops production databases, SSO, models and telemetry instead of inheriting them',()=>{
    const env=projectLocalEnvironment({PATH:'tools',APPDATA:'profile',DATABASE_URL:'remote',OIDC_ISSUER:'remote',OPENROUTER_API_KEY:'secret',MYCELLIOS_DIVE_API_KEY:'secret',MYCELLIOS_DIVE_USER_ID:'owner',SENTRY_DSN:'secret',AWS_PROFILE:'prod',NODE_OPTIONS:'--require remote'});
    assert.equal(env.PATH,'tools');assert.equal(env.APPDATA,'profile');
    for(const key of ['DATABASE_URL','OIDC_ISSUER','OPENROUTER_API_KEY','MYCELLIOS_DIVE_API_KEY','MYCELLIOS_DIVE_USER_ID','SENTRY_DSN','AWS_PROFILE','NODE_OPTIONS'])assert.equal(env[key],undefined);
    assert.equal(env.BETTER_AUTH_URL,'http://127.0.0.1:5192');
    assert.equal(env.API_PROXY_TARGET,'http://127.0.0.1:3100');
    assert.equal(env.DATA_DIR,localDataDir);assert.equal(env.RAKAZO_PROJECT_LOCAL,'1');
    assert.equal(env.MYCELLIOS_MEDIA_STUDIO_ENABLED,'true');
    assert.equal(env.MYCELLIOS_MANAGED_APPS_ENABLED,undefined);
  });
});
