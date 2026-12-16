import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform, SafeAreaView, ScrollView, StyleSheet, View } from 'react-native';
import { api, onSignOut, restore, signIn, signOut } from './src/api';
import { AccountChecks, Agents, Approvals, Compose, Inbox, Posts, Stats } from './src/screens';
import { Button, Row, Screen, T, useColors } from './src/ui';

const TABS = ['Posts', 'Compose', 'Approvals', 'Inbox', 'Stats', 'Agents', 'Settings'] as const;
type Tab = (typeof TABS)[number];

async function registerPush() {
  if (!Device.isDevice) return;
  if (!(await Notifications.requestPermissionsAsync()).granted) return;
  // Needs an EAS project id in a real build.
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
  const { data } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
  await api('/devices', 'POST', { platform: Platform.OS === 'ios' ? 'ios' : 'android', pushToken: data });
}

export default function App() {
  const [state, setState] = useState<'loading' | 'signedOut' | 'locked' | 'ready'>('loading');
  const [tab, setTab] = useState<Tab>('Posts');
  const [lock, setLock] = useState(false);
  const lockRef = useRef(false);
  const c = useColors();

  const unlock = async () => { if ((await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock PulseGrid' })).success) setState('ready'); };
  const ready = () => { setState('ready'); void registerPush().catch(() => {}); };

  useEffect(() => {
    onSignOut(() => setState('signedOut'));
    void (async () => {
      lockRef.current = (await SecureStore.getItemAsync('lock')) === '1';
      setLock(lockRef.current);
      if (!(await restore())) return setState('signedOut');
      if (!lockRef.current) return ready();
      setState('locked');
      await unlock();
    })();
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background' && lockRef.current) setState(s => (s === 'ready' ? 'locked' : s));
    });
    return () => sub.remove();
  }, []);

  const toggleLock = async () => {
    if (!lock && !(await LocalAuthentication.hasHardwareAsync() && await LocalAuthentication.isEnrolledAsync())) return Alert.alert('Set up a fingerprint or face unlock on this phone first.');
    lockRef.current = !lock;
    setLock(!lock);
    await SecureStore.setItemAsync('lock', lock ? '0' : '1');
  };

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]}>
      <StatusBar style="auto" />
      {state === 'loading' && <Screen><T muted>Loading…</T></Screen>}
      {state === 'signedOut' && (
        <Screen>
          <T title>PulseGrid</T>
          <T>Write once, post everywhere.</T>
          <Button label="Sign in" onPress={() => void signIn().then(ok => ok && ready(), (e: Error) => Alert.alert('Sign-in failed', e.message))} />
        </Screen>
      )}
      {state === 'locked' && <Screen><T>Locked</T><Button label="Unlock" onPress={() => void unlock()} /></Screen>}
      {state === 'ready' && (
        <>
          <View style={styles.fill}>
            {tab === 'Posts' && <Posts />}
            {tab === 'Compose' && <Compose done={() => setTab('Posts')} />}
            {tab === 'Approvals' && <Approvals />}
            {tab === 'Inbox' && <Inbox />}
            {tab === 'Stats' && <Stats />}
            {tab === 'Agents' && <Agents />}
            {tab === 'Settings' && (
              <Screen>
                <AccountChecks />
                <Button quiet label={`Biometric lock: ${lock ? 'on' : 'off'}`} onPress={() => void toggleLock()} />
                <Button quiet label="Sign out" onPress={() => void signOut()} />
              </Screen>
            )}
          </View>
          <View style={[styles.tabs, { borderColor: c.line }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <Row>{TABS.map(t => <Button key={t} quiet={t !== tab} label={t} onPress={() => setTab(t)} />)}</Row>
            </ScrollView>
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, tabs: { borderTopWidth: 1, padding: 8 } });
