'use strict';
// Cloud mode uses a single versioned JSON document per authenticated user.
// Demo is a separate local workspace and never uploaded automatically.
let client=null, user=null, mode=null, revision=null, state=null, selected=null, saving=false, authBusy=false, authMode='login', apartmentAction='add', recovery=false, generation=0;
const config=window.METERS_CONFIG||{};
function publicKey(k){if(typeof k!=='string')return false;if(k.startsWith('sb_publishable_'))return true;try{return JSON.parse(atob(k.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}catch{return false;}}
const configured=typeof config.url==='string'&&/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(config.url)&&publicKey(config.publishableKey);
const uid=()=>globalThis.crypto?.randomUUID?.()||'apt_'+Date.now()+'_'+Math.random().toString(36).slice(2);
const freshState=()=>({apartments:[{id:uid(),name:'Моя квартира',data:makeDefault()}]});
const activeApartment=()=>state.apartments.find(a=>a.id===selected);
const validState=s=>s&&Array.isArray(s.apartments)&&s.apartments.length>0&&s.apartments.length<=100&&new Set(s.apartments.map(a=>a.id)).size===s.apartments.length&&s.apartments.every(a=>a&&typeof a.id==='string'&&typeof a.name==='string'&&validateDb(a.data));
const clone=s=>JSON.parse(JSON.stringify(s));
function syncStatus(message,error=false){byId('sync-status').textContent=message;byId('sync-status').className='sub '+(error?'sync-error':'sync-ok');}
function authMessage(message){byId('auth-message').textContent=message;}
function busyAuth(b){authBusy=b;for(const e of byId('auth-screen').querySelectorAll('button,input'))e.disabled=b;}
function setAuthMode(m){authMode=m;const resetting=m==='reset',updating=m==='update';
  byId('auth-tabs').hidden=resetting||updating;byId('demo-section').hidden=updating;
  byId('email-label').hidden=updating;byId('email').required=!updating;
  byId('password-label').hidden=resetting;byId('password').required=!resetting;byId('password').value='';
  byId('password').autocomplete=m==='signup'||updating?'new-password':'current-password';
  byId('auth-submit').textContent={login:'Войти',signup:'Зарегистрироваться',reset:'Отправить ссылку',update:'Сохранить новый пароль'}[m];
  byId('reset-link').hidden=m!=='login';byId('back-login').hidden=!resetting;
  byId('login-tab').className=m==='login'?'soft':'secondary';byId('signup-tab').className=m==='signup'?'soft':'secondary';
  byId('auth-caption').textContent=({login:'Войдите, чтобы сохранить показания и историю в личном кабинете.',signup:'Создайте личный кабинет для своих квартир.',reset:'Введите электронную почту для восстановления пароля.',update:'Установите новый пароль не короче 8 символов.'})[m];
  authMessage(!configured?'Облачный режим пока не подключён. Можно проверить приложение без аккаунта.':'');
}
function explain(e){const t=e?.message||String(e);if(/Invalid login credentials/i.test(t))return 'Неверная почта или пароль.';if(/Email not confirmed/i.test(t))return 'Подтвердите электронную почту.';if(/rate limit/i.test(t))return 'Слишком много запросов. Попробуйте позже.';return t;}
function clearWorkspace(){generation++;mode=null;user=null;state=null;selected=null;revision=null;db=makeDefault();draft={};dirty=false;byId('workspace').hidden=true;byId('meter-list').replaceChildren();byId('history').replaceChildren();byId('apartments').replaceChildren();byId('prev-date').value='';byId('curr-date').value='';byId('account-name').textContent='';byId('auth-screen').hidden=false;byId('apartment-form').hidden=true;}
function selectApartment(id){selected=id;db=activeApartment().data;byId('apartments').value=id;buildDraft(currentMonth);renderRows();renderHistory();setStatus(db.records[currentMonth]?'Загружен расчёт':'Введите показания и даты',false,!!db.records[currentMonth]);}
function renderApartments(){const el=byId('apartments');el.replaceChildren();for(const a of state.apartments){const o=document.createElement('option');o.value=a.id;o.textContent=a.name;el.append(o);}el.value=selected;byId('delete-apartment').disabled=state.apartments.length===1;}
function showWorkspace(s,accountMode,u,rev){if(!validState(s))throw Error('Неверный формат данных. Не перезаписываем сохранённую историю.');state=s;mode=accountMode;user=u;revision=rev;for(const a of state.apartments)a.data=upgrade(a.data);selected=state.apartments[0].id;byId('auth-screen').hidden=true;byId('workspace').hidden=false;byId('account-name').textContent=u?.email||'Тестовый режим';byId('sync').hidden=mode!=='cloud';renderApartments();selectApartment(selected);syncStatus(mode==='cloud'?'Данные загружены из облака':'Данные хранятся на этом устройстве');}
async function loadCloud(u){let {data,error}=await client.from('meter_workspaces').select('payload,revision').eq('user_id',u.id).maybeSingle();if(error)throw error;
  if(!data){const result=await client.from('meter_workspaces').insert({user_id:u.id,payload:freshState(),revision:0}).select('payload,revision').single();if(result.error){const retry=await client.from('meter_workspaces').select('payload,revision').eq('user_id',u.id).maybeSingle();if(retry.error||!retry.data)throw result.error;data=retry.data;}else data=result.data;}
  return data;
}
async function enterCloud(session){const sessionGeneration=++generation;busyAuth(true);authMessage('Загружаем личный кабинет…');try{const result=await loadCloud(session.user);if(generation!==sessionGeneration)return;showWorkspace(result.payload,'cloud',session.user,result.revision);}catch(e){if(generation===sessionGeneration){authMessage('Не удалось загрузить данные: '+explain(e));}}finally{busyAuth(false);}}
async function storeWorkspace(){if(!state||saving)return false;saving=true;byId('workspace').inert=true;try{activeApartment().data=db;if(mode==='demo'){localStorage.setItem(KEY,JSON.stringify(state));syncStatus('Сохранено на этом устройстве');return true;}
    const {data,error}=await client.from('meter_workspaces').update({payload:clone(state),revision:revision+1}).eq('user_id',user.id).eq('revision',revision).select('revision');if(error)throw error;if(!data?.length)throw Error('Данные изменились на другом устройстве. Скачайте резервную копию и обновите данные из облака.');revision=data[0].revision;syncStatus('Сохранено в облаке');return true;
  }catch(e){const message='Не сохранено: '+explain(e);syncStatus(message,true);setStatus(message,true);return false;}finally{saving=false;byId('workspace').inert=false;}}
function canLeave(){return !dirty||confirm('Есть несохранённые показания. Продолжить без сохранения?');}
byId('apartments').onchange=e=>{if(!canLeave()){e.target.value=selected;return;}selectApartment(e.target.value);};
byId('add-apartment').onclick=()=>{if(!canLeave())return;apartmentAction='add';byId('apartment-name').value='';byId('apartment-form').hidden=false;byId('apartment-name').focus();};
byId('rename-apartment').onclick=()=>{apartmentAction='rename';byId('apartment-name').value=activeApartment().name;byId('apartment-form').hidden=false;byId('apartment-name').focus();};
byId('cancel-apartment').onclick=()=>byId('apartment-form').hidden=true;
byId('apartment-form').onsubmit=async e=>{e.preventDefault();const name=byId('apartment-name').value.trim();if(!name)return;const before=clone(state);const oldSelected=selected;const adding=apartmentAction==='add';if(adding){if(state.apartments.length>=100){syncStatus('Достигнут лимит квартир',true);return;}state.apartments.push({id:uid(),name,data:makeDefault()});}else activeApartment().name=name;
  if(!await storeWorkspace()){state=before;selected=oldSelected;activeApartment().data=db;return;}byId('apartment-form').hidden=true;if(adding)selected=state.apartments.at(-1).id;renderApartments();if(adding)selectApartment(selected);
};
byId('delete-apartment').onclick=async()=>{if(state.apartments.length<=1||!confirm('Удалить выбранную квартиру вместе с её историей?'))return;const before=state.apartments,old=selected,oldDb=db;state.apartments=before.filter(a=>a.id!==old);selected=state.apartments[0].id;db=activeApartment().data;
  if(!await storeWorkspace()){state.apartments=before;selected=old;db=oldDb;return;}renderApartments();selectApartment(selected);
};
byId('sync').onclick=async()=>{if(!canLeave())return;byId('workspace').inert=true;try{const x=await loadCloud(user);const old=selected;if(!validState(x.payload))throw Error('Неверный формат облачных данных');state=x.payload;revision=x.revision;for(const a of state.apartments)a.data=upgrade(a.data);selected=state.apartments.some(a=>a.id===old)?old:state.apartments[0].id;renderApartments();selectApartment(selected);syncStatus('Данные обновлены из облака');}catch(e){syncStatus(explain(e),true);}finally{byId('workspace').inert=false;}};
byId('logout').onclick=async()=>{if(!canLeave())return;const cloud=mode==='cloud';if(cloud){byId('workspace').inert=true;try{const result=await client.auth.signOut({scope:'local'});if(result.error)throw result.error;}catch(e){syncStatus('Не удалось выйти: '+explain(e),true);return;}finally{byId('workspace').inert=false;}}clearWorkspace();setAuthMode('login');};
byId('demo').onclick=()=>{try{let s;try{s=JSON.parse(localStorage.getItem(KEY));}catch{}if(!validState(s))s=freshState();showWorkspace(s,'demo',null,null);}catch(e){authMessage(explain(e));}};
byId('login-tab').onclick=()=>setAuthMode('login');byId('signup-tab').onclick=()=>setAuthMode('signup');byId('reset-link').onclick=()=>setAuthMode('reset');byId('back-login').onclick=()=>setAuthMode('login');
const redirect=()=>location.origin+location.pathname;
byId('auth-form').onsubmit=async e=>{e.preventDefault();if(!client){authMessage('Облачный режим ещё не подключён. Используйте тестовый режим.');return;}busyAuth(true);authMessage('Подождите…');const email=byId('email').value.trim(),password=byId('password').value;try{
  if(authMode==='login'){const {data,error}=await client.auth.signInWithPassword({email,password});if(error)throw error;await enterCloud(data.session);}
  else if(authMode==='signup'){const {data,error}=await client.auth.signUp({email,password,options:{emailRedirectTo:redirect()}});if(error)throw error;if(data.session)await enterCloud(data.session);else authMessage('Проверьте почту и подтвердите регистрацию, затем войдите.');}
  else if(authMode==='reset'){const {error}=await client.auth.resetPasswordForEmail(email,{redirectTo:redirect()});if(error)throw error;authMessage('Если аккаунт существует, на почту придёт ссылка для восстановления.');}
  else if(authMode==='update'){const {error}=await client.auth.updateUser({password});if(error)throw error;recovery=false;const {error:outError}=await client.auth.signOut({scope:'local'});if(outError)throw outError;clearWorkspace();setAuthMode('login');authMessage('Пароль изменён. Войдите с новым паролем.');}
}catch(e){authMessage(explain(e));}finally{byId('password').value='';busyAuth(false);}};
function initCloud(){setAuthMode('login');if(!configured)return;busyAuth(true);authMessage('Подключение к облаку…');const script=document.createElement('script');script.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0';script.onload=async()=>{try{client=window.supabase.createClient(config.url,config.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:'implicit'}});const hashRecovery=new URLSearchParams(location.hash.slice(1)).get('type')==='recovery';recovery=hashRecovery;client.auth.onAuthStateChange((event,session)=>{if(event==='PASSWORD_RECOVERY'){recovery=true;setTimeout(()=>{clearWorkspace();setAuthMode('update');busyAuth(false);},0);}if((event==='SIGNED_OUT'||(event==='SIGNED_IN'&&session?.user?.id!==user?.id))&&mode==='cloud'){const apply=()=>{if(saving){setTimeout(apply,50);return;}clearWorkspace();setAuthMode('login');if(event==='SIGNED_IN'&&session)enterCloud(session);};setTimeout(apply,0);}});
  const {data,error}=await client.auth.getSession();if(error)throw error;if(recovery&&data.session){setAuthMode('update');}else if(data.session)await enterCloud(data.session);else authMessage('');
}catch(e){authMessage('Ошибка подключения: '+explain(e));}finally{busyAuth(false);}};script.onerror=()=>{busyAuth(false);authMessage('Не удалось загрузить модуль авторизации. Проверьте интернет.');};document.head.append(script);}
initCloud();
