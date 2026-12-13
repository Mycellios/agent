import { useLingui } from "@lingui/react/macro";
import { Button, Input } from "@mycellios/ui-web";
import { useState, type FormEvent } from "react";
import { useSpaceRpc } from "../../lib/space-rpc";

export function PairedAntseed({ disabled, onConnected }: { disabled?: boolean; onConnected(): void }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [devices, setDevices] = useState<Array<{ deviceKey: string; name: string }>>();
  const [deviceKey, setDeviceKey] = useState("");
  const [connections, setConnections] = useState<Array<{ id: string; deviceKey: string; modelIds: string[] }>>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const connection = connections.find(item => item.deviceKey === deviceKey);

  async function discover() {
    setBusy(true);
    setError("");
    setDeviceKey("");
    try {
      const [available, saved] = await Promise.all([
        rpc.models.pairedAntseedDevices(), rpc.models.pairedAntseedConnections(),
      ]);
      setDevices(available);
      setConnections(saved);
      if (available.length === 1) setDeviceKey(available[0]!.deviceKey);
    } catch {
      setError(t`Could not find your paired computers. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deviceKey || busy || disabled) return;
    const form = event.currentTarget;
    const apiKey = new FormData(form).get("gatewayKey");
    if (typeof apiKey !== "string" || !apiKey.trim()) return;
    form.reset();
    setError("");
    setBusy(true);
    try {
      const result = await rpc.models.connectPairedAntseed({ deviceKey, apiKey: apiKey.trim(), replaceConnectionId: connection?.id });
      setConnections(previous => [...previous.filter(item => item.deviceKey !== deviceKey), { ...result, deviceKey }]);
      onConnected();
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "AntSeed rejected the gateway key."
        ? t`AntSeed rejected the gateway key.`
        : t`Could not connect. Check that the selected Desktop and its AntSeed gateway are online.`);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!connection || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      await rpc.models.removePairedAntseed({ id: connection.id });
      setConnections(previous => previous.filter(item => item.id !== connection.id));
      onConnected();
    } catch {
      setError(t`Could not disconnect. Leave the selected Desktop online and try again.`);
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-3 px-4 py-3">
    <p className="font-medium">{t`AntSeed Desktop`}</p>
    <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => void discover()}>
      {t`Find paired computers`}
    </Button>
    {devices?.length === 0 && <p role="status" className="text-sm text-muted-foreground">
      {t`Open the latest Mycellios Desktop on a paired computer, then try again.`}
    </p>}
    {devices && devices.length > 1 && <fieldset className="space-y-2" disabled={disabled || busy}>
      <legend className="text-sm">{t`Choose the computer running AntSeed`}</legend>
      <div className="flex flex-wrap gap-2">
        {devices.map(device => <Button key={device.deviceKey} type="button" variant={device.deviceKey === deviceKey ? "default" : "outline"}
          size="sm" aria-pressed={device.deviceKey === deviceKey} onClick={() => setDeviceKey(device.deviceKey)}>
          {device.name}
        </Button>)}
      </div>
    </fieldset>}
    {deviceKey && <form key={deviceKey} className="space-y-2" onSubmit={connect}>
      <label className="block text-sm">
        {t`Gateway key`}
        <Input className="mt-1" type="password" name="gatewayKey" required maxLength={4096}
          autoComplete="off" disabled={disabled || busy} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={disabled || busy}>
          {connection ? t`Replace key` : t`Connect AntSeed Desktop`}
        </Button>
        {connection && <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => void disconnect()}>
          {t`Disconnect`}
        </Button>}
      </div>
    </form>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {connection && <details open>
      <summary className="text-sm">{t`${connection.modelIds.length} AntSeed models available`}</summary>
      <ul className="mt-2 max-h-48 overflow-auto text-sm text-muted-foreground">
        {connection.modelIds.map(model => <li key={model} className="break-words">{model}</li>)}
      </ul>
    </details>}
  </div>;
}
