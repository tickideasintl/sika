"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Save, Eye, EyeOff, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { isSameAiEndpoint } from "@/lib/ai-endpoint-address";

type AIProvider = "openai" | "openrouter" | "groq" | "together" | "ollama" | "custom";

interface ProviderDefaults {
  endpoint: string;
  models: string[];
}

interface Settings {
  id: string;
  provider: AIProvider;
  apiEndpoint: string;
  hasApiKey: boolean;
  model: string;
  isEnabled: boolean;
}

const PROVIDER_LABELS: Record<AIProvider, string> = {
  openai: "OpenAI",
  openrouter: "OpenRouter",
  groq: "Groq",
  together: "Together AI",
  ollama: "Ollama (Local)",
  custom: "Custom Provider",
};

const PROVIDER_DESCRIPTIONS: Record<AIProvider, string> = {
  openai: "Official OpenAI API with GPT-4o models",
  openrouter: "Access 100+ models including free tiers",
  groq: "Ultra-fast inference at competitive prices",
  together: "Open-source models with great pricing",
  ollama: "Run models locally on your machine",
  custom: "Any OpenAI-compatible API endpoint",
};

const SAVED_KEY_MASK = "••••••••••••••••";

export function AIProviderSettings() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedSettings, setSavedSettings] = useState<Settings | null>(null);
  const [defaults, setDefaults] = useState<Record<AIProvider, ProviderDefaults> | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [hasModifiedKey, setHasModifiedKey] = useState(false);

  const fetchSettings = useCallback(async () => {
    try {
      // eslint-disable-next-line no-restricted-syntax -- /api/ai-provider is user-scoped (requireAuth); the key is shared across the user's workspaces.
      const response = await fetch("/api/ai-provider");
      if (!response.ok) throw new Error("Failed to fetch settings");
      const data = await response.json();
      setSettings(data.settings);
      setSavedSettings(data.settings);
      setDefaults(data.defaults);
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to load AI provider settings",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  const handleSave = async () => {
    if (!settings || !savedSettings) return;

    setSaving(true);
    try {
      const body: Record<string, unknown> = { isEnabled: settings.isEnabled };

      // Left out when only the switch changed, so an out-of-date tab cannot undo a newer provider and its key.
      // Otherwise sent together, so a key is always saved for the provider shown here.
      if (
        hasModifiedKey ||
        settings.provider !== savedSettings.provider ||
        settings.apiEndpoint !== savedSettings.apiEndpoint ||
        settings.model !== savedSettings.model
      ) {
        body.provider = settings.provider;
        body.apiEndpoint = settings.apiEndpoint;
        body.model = settings.model;
      }

      // Only include API key if it was modified; an empty value removes the saved key
      if (hasModifiedKey) {
        body.apiKey = apiKeyInput;
      }

      // eslint-disable-next-line no-restricted-syntax -- user-scoped (requireAuth); the key is shared across the user's workspaces.
      const response = await fetch("/api/ai-provider", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Failed to save settings");

      setSettings(data.settings);
      setSavedSettings(data.settings);
      setHasModifiedKey(false);
      setApiKeyInput("");

      toast({
        title: "Settings saved",
        description: "AI provider configuration has been updated.",
      });
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to save settings",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleProviderChange = (provider: AIProvider) => {
    if (!settings || !savedSettings || !defaults) return;

    const isSavedProvider = provider === savedSettings.provider;
    const defaultConfig = defaults[provider];
    setSettings({
      ...settings,
      provider,
      apiEndpoint: isSavedProvider ? savedSettings.apiEndpoint : defaultConfig.endpoint,
      model: isSavedProvider ? savedSettings.model : defaultConfig.models[0] || "",
    });
    setApiKeyInput("");
    setHasModifiedKey(false);
  };

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-72" />
        </CardHeader>
        <CardContent className="space-y-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (!settings || !savedSettings || !defaults) {
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-sm text-muted-foreground">Failed to load settings.</p>
        </CardContent>
      </Card>
    );
  }

  const availableModels = defaults[settings.provider]?.models || [];

  const keyIsOptional = settings.provider === "ollama" || settings.provider === "custom";
  const providerChanged = settings.provider !== savedSettings.provider;
  const savedKeyApplies =
    savedSettings.hasApiKey &&
    !providerChanged &&
    isSameAiEndpoint(settings.apiEndpoint, savedSettings.apiEndpoint);
  const savedKeyDropped = savedSettings.hasApiKey && !savedKeyApplies;
  const showsSavedKey = savedKeyApplies && !hasModifiedKey;

  let keyHint = keyIsOptional
    ? "Leave this blank if your provider needs no key. A key you enter is encrypted."
    : "Your API key is encrypted and stored securely.";
  if (showsSavedKey) {
    keyHint = "API key is saved. Enter a new one to replace it, or clear it to remove it.";
  } else if (savedKeyApplies && !apiKeyInput) {
    keyHint = "Saving will remove the saved API key.";
  } else if (savedKeyDropped && !apiKeyInput) {
    const savedFor = providerChanged
      ? PROVIDER_LABELS[savedSettings.provider]
      : savedSettings.apiEndpoint;
    keyHint = `Your saved key is for ${savedFor}, so it will not be used here and saving will remove it. ${
      keyIsOptional
        ? "Enter a new key only if this provider needs one."
        : `Enter a new key for ${providerChanged ? PROVIDER_LABELS[settings.provider] : "this address"}.`
    }`;
  } else if (!keyIsOptional && !apiKeyInput) {
    keyHint =
      settings.provider === "openai"
        ? "No key is saved. OpenAI needs one, unless this server already provides it."
        : `No key is saved. ${PROVIDER_LABELS[settings.provider]} needs one.`;
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="font-display text-base font-semibold leading-none tracking-[-0.015em]">
          AI provider
        </h2>
        <CardDescription>
          Configure your AI provider for receipt scanning. Use OpenAI,
          OpenRouter, Groq, or any OpenAI-compatible API.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-0">
        {/* Enable/Disable Toggle */}
        <div className="flex items-center justify-between gap-4 border-t border-border/60 py-3.5">
          <div className="space-y-0.5">
            <Label>Enable AI features</Label>
            <p className="text-xs text-muted-foreground">
              Turn on to use AI-powered receipt scanning
            </p>
          </div>
          <Switch
            aria-label="Enable AI features"
            checked={settings.isEnabled}
            onCheckedChange={(checked: boolean) =>
              setSettings({ ...settings, isEnabled: checked })
            }
          />
        </div>

        {/* Provider Selection */}
        <div className="space-y-1.5 border-t border-border/60 py-3.5">
          <Label htmlFor="provider">AI provider</Label>
          <Select
            value={settings.provider}
            onValueChange={(value) => handleProviderChange(value as AIProvider)}
          >
            <SelectTrigger id="provider" aria-label="AI provider">
              <SelectValue placeholder="Select a provider" />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(PROVIDER_LABELS) as AIProvider[]).map((provider) => (
                <SelectItem key={provider} value={provider}>
                  <div className="flex flex-col items-start">
                    <span>{PROVIDER_LABELS[provider]}</span>
                    <span className="text-xs text-muted-foreground">
                      {PROVIDER_DESCRIPTIONS[provider]}
                    </span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* API Endpoint */}
        <div className="space-y-1.5 border-t border-border/60 py-3.5">
          <Label htmlFor="endpoint">API endpoint</Label>
          <Input
            id="endpoint"
            value={settings.apiEndpoint}
            onChange={(e) =>
              setSettings({ ...settings, apiEndpoint: e.target.value })
            }
            placeholder="https://api.example.com/v1"
          />
          <p className="text-xs text-muted-foreground">
            The base URL for your AI provider&apos;s API
          </p>
        </div>

        {/* API Key */}
        <div className="space-y-1.5 border-t border-border/60 py-3.5">
          <Label htmlFor="apiKey">API key</Label>
          <div className="relative">
            <Input
              id="apiKey"
              type={showApiKey ? "text" : "password"}
              aria-describedby="apiKeyHint"
              value={showsSavedKey ? SAVED_KEY_MASK : apiKeyInput}
              onChange={(e) => {
                setApiKeyInput(e.target.value.replaceAll("•", ""));
                setHasModifiedKey(true);
              }}
              placeholder={keyIsOptional ? "Optional" : "Enter your API key"}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-2 top-1/2 -translate-y-1/2"
              onClick={() => setShowApiKey(!showApiKey)}
              aria-label={showApiKey ? "Hide API key" : "Show API key"}
            >
              {showApiKey ? (
                <EyeOff className="size-4" />
              ) : (
                <Eye className="size-4" />
              )}
            </Button>
          </div>
          <p
            id="apiKeyHint"
            aria-live="polite"
            className={savedKeyDropped && !apiKeyInput ? "text-xs text-foreground" : "text-xs text-muted-foreground"}
          >
            {keyHint}
          </p>
        </div>

        {/* Model Selection */}
        <div className="space-y-1.5 border-t border-border/60 py-3.5">
          <Label htmlFor="model">Model</Label>
          {availableModels.length > 0 ? (
            <Select
              value={settings.model}
              onValueChange={(value) => setSettings({ ...settings, model: value })}
            >
              <SelectTrigger id="model" aria-label="Model">
                <SelectValue placeholder="Select a model" />
              </SelectTrigger>
              <SelectContent>
                {availableModels.map((model) => (
                  <SelectItem key={model} value={model}>
                    {model}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id="model"
              value={settings.model}
              onChange={(e) => setSettings({ ...settings, model: e.target.value })}
              placeholder="Enter model name (e.g., gpt-4o)"
            />
          )}
          <p className="text-xs text-muted-foreground">
            Choose a model that supports vision for receipt scanning
          </p>
        </div>

        {/* Provider-specific hints */}
        {settings.provider === "openrouter" && (
          <div className="mt-3 rounded-xl bg-secondary p-4 text-sm">
            <p className="flex items-center gap-2 font-medium">
              <Sparkles className="size-4 text-primary" />
              Free models available on OpenRouter
            </p>
            <p className="mt-1 text-muted-foreground">
              Try <code className="rounded bg-background px-1">google/gemma-3-27b-it</code> or{" "}
              <code className="rounded bg-background px-1">meta-llama/llama-3.2-11b-vision-instruct</code> for free vision capabilities.
            </p>
          </div>
        )}

        {settings.provider === "ollama" && (
          <div className="mt-3 rounded-xl bg-secondary p-4 text-sm">
            <p className="font-medium">Local AI Setup</p>
            <p className="mt-1 text-muted-foreground">
              Make sure Ollama is running locally. Install vision models with:{" "}
              <code className="rounded bg-background px-1">ollama pull llava</code>
            </p>
            <p className="mt-1 text-muted-foreground">
              If Sika runs in Docker, <code className="rounded bg-background px-1">localhost</code> is
              Sika&apos;s own container, so enter an address that container can reach. See
              Troubleshooting in docs/SETUP.md.
            </p>
          </div>
        )}

        {/* Save Button */}
        <div className="flex justify-end border-t border-border/60 pt-4">
          <Button onClick={handleSave} disabled={saving}>
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="size-4" />
                Save settings
              </>
            )}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
