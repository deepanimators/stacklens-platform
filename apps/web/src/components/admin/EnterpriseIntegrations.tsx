import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { 
  CheckCircle, 
  AlertCircle, 
  Slack, 
  BookOpen, 
  Trello, 
  RefreshCw, 
  ShieldCheck,
  ExternalLink,
  Save,
  Play,
  Square,
  Zap,
  Activity,
  Bell,
  PhoneCall
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { authenticatedRequest } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";

export function EnterpriseIntegrations() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("jira");

  // --- Jira Queries & Mutations ---
  const { data: jiraStatus, refetch: refetchJira } = useQuery({
    queryKey: ["jira-config-status"],
    queryFn: () => authenticatedRequest("GET", "/api/jira/status"),
  });

  const { data: automationStatus, refetch: refetchAutomation } = useQuery({
    queryKey: ["automation-status"],
    queryFn: () => authenticatedRequest("GET", "/api/automation/status"),
  });

  const { data: watcherStatus, refetch: refetchWatcher } = useQuery({
    queryKey: ["watcher-status"],
    queryFn: () => authenticatedRequest("GET", "/api/watcher/status"),
  });

  const updateJiraMutation = useMutation({
    mutationFn: (config: any) => authenticatedRequest("POST", "/api/jira/config", config),
    onSuccess: () => {
      toast({ title: "Success", description: "Jira configuration updated" });
      refetchJira();
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const testJiraMutation = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/jira/test"),
    onSuccess: () => toast({ title: "Success", description: "Jira connection verified" }),
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const toggleAutomationMutation = useMutation({
    mutationFn: (enabled: boolean) => authenticatedRequest("POST", "/api/automation/toggle", { enabled }),
    onSuccess: () => {
      toast({ title: "Success", description: "Automation visibility updated" });
      refetchAutomation();
    },
  });

  const startWatcherMutation = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/watcher/start", { logFilePath: "data/pos-application.log" }),
    onSuccess: () => {
      toast({ title: "Success", description: "Log watcher started" });
      refetchWatcher();
    },
  });

  const stopWatcherMutation = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/watcher/stop"),
    onSuccess: () => {
      toast({ title: "Success", description: "Log watcher stopped" });
      refetchWatcher();
    },
  });

  // --- Confluence Queries & Mutations ---
  const { data: confluenceStatus, refetch: refetchConfluence } = useQuery({
    queryKey: ["confluence-config-status"],
    queryFn: () => authenticatedRequest("GET", "/api/confluence/status"),
  });

  const updateConfluenceMutation = useMutation({
    mutationFn: (config: any) => authenticatedRequest("POST", "/api/confluence/config", config),
    onSuccess: () => {
      toast({ title: "Success", description: "Confluence configuration updated" });
      refetchConfluence();
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // --- Slack Queries & Mutations ---
  const { data: slackStatus, refetch: refetchSlack } = useQuery({
    queryKey: ["slack-config-status"],
    queryFn: () => authenticatedRequest("GET", "/api/slack/status"),
  });

  const updateSlackMutation = useMutation({
    mutationFn: (config: any) => authenticatedRequest("POST", "/api/slack/config", config),
    onSuccess: () => {
      toast({ title: "Success", description: "Slack configuration updated" });
      refetchSlack();
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const testSlackMutation = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/slack/test-message", { message: "Test message from StackLens Admin" }),
    onSuccess: () => toast({ title: "Success", description: "Test message sent to Slack" }),
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // --- PagerDuty Queries & Mutations ---
  const { data: pdStatus, refetch: refetchPD } = useQuery({
    queryKey: ["pagerduty-config-status"],
    queryFn: () => authenticatedRequest("GET", "/api/pagerduty/status"),
  });

  const updatePDMutation = useMutation({
    mutationFn: (config: any) => authenticatedRequest("POST", "/api/pagerduty/config", config),
    onSuccess: () => {
      toast({ title: "Success", description: "PagerDuty configuration updated" });
      refetchPD();
    },
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const testPDMutation = useMutation({
    mutationFn: () => authenticatedRequest("POST", "/api/pagerduty/test", { 
      summary: "Test incident from StackLens AI",
      severity: "info",
      source: "StackLens Admin UI"
    }),
    onSuccess: () => toast({ title: "Success", description: "Test incident created in PagerDuty" }),
    onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold">Enterprise Integrations</h2>
          <p className="text-sm text-muted-foreground">
            Connect StackLens to your enterprise tools for better context and automation.
          </p>
        </div>
        <Button onClick={() => { refetchJira(); refetchConfluence(); refetchSlack(); refetchPD(); }} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 mr-2" />
          Refresh Status
        </Button>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="jira" className="flex items-center gap-2">
            <Trello className="h-4 w-4" /> Jira
          </TabsTrigger>
          <TabsTrigger value="confluence" className="flex items-center gap-2">
            <BookOpen className="h-4 w-4" /> Confluence
          </TabsTrigger>
          <TabsTrigger value="slack" className="flex items-center gap-2">
            <Slack className="h-4 w-4" /> Slack
          </TabsTrigger>
          <TabsTrigger value="pagerduty" className="flex items-center gap-2">
            <Bell className="h-4 w-4" /> PagerDuty
          </TabsTrigger>
        </TabsList>

        {/* JIRA CONTENT */}
        <TabsContent value="jira" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="col-span-1 md:col-span-2">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Jira Configuration</CardTitle>
                    <CardDescription>Connect to your Jira Cloud instance.</CardDescription>
                  </div>
                  <Badge variant={jiraStatus?.configured ? "default" : "outline"} className={jiraStatus?.configured ? "bg-green-100 text-green-800 hover:bg-green-100" : ""}>
                    {jiraStatus?.configured ? "Connected" : "Not Configured"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {jiraStatus?.configured ? (
                  <Alert className="bg-blue-50 border-blue-200">
                    <ShieldCheck className="h-4 w-4 text-blue-600" />
                    <AlertTitle>Active Connection</AlertTitle>
                    <AlertDescription>
                      Connected to <strong>{jiraStatus.host}</strong> (Project: {jiraStatus.projectKey})
                    </AlertDescription>
                  </Alert>
                ) : (
                  <Alert variant="destructive" className="bg-red-50 border-red-200 text-red-800">
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Config Required</AlertTitle>
                    <AlertDescription>Please provide your Jira credentials to enable automation.</AlertDescription>
                  </Alert>
                )}

                <form className="space-y-4 pt-4 border-t" onSubmit={(e) => {
                  e.preventDefault();
                  const formData = new FormData(e.currentTarget);
                  updateJiraMutation.mutate(Object.fromEntries(formData));
                }}>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="host">Jira Host</Label>
                      <Input id="host" name="host" defaultValue={jiraStatus?.host || ""} placeholder="company.atlassian.net" required />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="projectKey">Project Key</Label>
                      <Input id="projectKey" name="projectKey" defaultValue={jiraStatus?.projectKey || ""} placeholder="STACK" required />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="userEmail">User Email</Label>
                      <Input id="userEmail" name="userEmail" type="email" defaultValue={jiraStatus?.userEmail || ""} placeholder="admin@company.com" required />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="apiToken">API Token</Label>
                      <Input id="apiToken" name="apiToken" type="password" placeholder="••••••••••••••••" required={!jiraStatus?.configured} />
                    </div>
                  </div>
                  <div className="flex gap-4">
                    <Button type="submit" disabled={updateJiraMutation.isPending} className="flex-1">
                      {updateJiraMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                      Save Jira Configuration
                    </Button>
                    {jiraStatus?.configured && (
                      <Button type="button" variant="outline" onClick={() => testJiraMutation.mutate()} disabled={testJiraMutation.isPending}>
                        {testJiraMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : <CheckCircle className="h-4 w-4 mr-2" />}
                        Test
                      </Button>
                    )}
                  </div>
                </form>
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Zap className="h-4 w-4 text-yellow-500" />
                    Automation Status
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center justify-between mb-4">
                    <span className="text-sm text-muted-foreground">{automationStatus?.enabled ? "Active" : "Paused"}</span>
                    <Switch 
                      checked={automationStatus?.enabled || false} 
                      onCheckedChange={(checked) => toggleAutomationMutation.mutate(checked)}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="bg-muted p-2 rounded">
                      <p className="text-muted-foreground">Created</p>
                      <p className="font-bold text-base">{automationStatus?.ticketsCreated || 0}</p>
                    </div>
                    <div className="bg-muted p-2 rounded">
                      <p className="text-muted-foreground">Updated</p>
                      <p className="font-bold text-base">{automationStatus?.ticketsUpdated || 0}</p>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Activity className="h-4 w-4 text-blue-500" />
                    Log Watcher
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center justify-between">
                    <Badge variant={watcherStatus?.isWatching ? "default" : "outline"}>
                      {watcherStatus?.isWatching ? "Watching" : "Idle"}
                    </Badge>
                    <div className="flex gap-2">
                      {!watcherStatus?.isWatching ? (
                        <Button size="sm" onClick={() => startWatcherMutation.mutate()} disabled={startWatcherMutation.isPending}>
                          <Play className="h-3 w-3 mr-1" /> Start
                        </Button>
                      ) : (
                        <Button size="sm" variant="destructive" onClick={() => stopWatcherMutation.mutate()} disabled={stopWatcherMutation.isPending}>
                          <Square className="h-3 w-3 mr-1" /> Stop
                        </Button>
                      )}
                    </div>
                  </div>
                  {watcherStatus?.isWatching && (
                    <div className="text-xs text-muted-foreground animate-pulse">
                      Monitoring pos-application.log...
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* CONFLUENCE CONTENT */}
        <TabsContent value="confluence">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Confluence Wiki</CardTitle>
                  <CardDescription>Retrieve runbooks and documentation strategies for predictive fixes.</CardDescription>
                </div>
                <Badge variant={confluenceStatus?.configured ? "default" : "outline"} className={confluenceStatus?.configured ? "bg-green-100 text-green-800 hover:bg-green-100" : ""}>
                  {confluenceStatus?.configured ? "Connected" : "Not Configured"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {confluenceStatus?.configured ? (
                <Alert className="bg-blue-50 border-blue-200">
                  <ShieldCheck className="h-4 w-4 text-blue-600" />
                  <AlertTitle>Active Connection</AlertTitle>
                  <AlertDescription>
                    Connected to <strong>{confluenceStatus.host}</strong> (Space: {confluenceStatus.spaceKey})
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert className="bg-amber-50 border-amber-200 text-amber-800">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>Setup Required</AlertTitle>
                  <AlertDescription>Connect Confluence to give AI agents access to your runbooks.</AlertDescription>
                </Alert>
              )}

              <form className="space-y-4 pt-4 border-t" onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                updateConfluenceMutation.mutate(Object.fromEntries(formData));
              }}>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="host">Confluence Host</Label>
                    <Input id="host" name="host" defaultValue={confluenceStatus?.host || ""} placeholder="company.atlassian.net" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="spaceKey">Space Key</Label>
                    <Input id="spaceKey" name="spaceKey" defaultValue={confluenceStatus?.spaceKey || ""} placeholder="DOCS" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="userEmail">User Email</Label>
                    <Input id="userEmail" name="userEmail" type="email" defaultValue={confluenceStatus?.userEmail || ""} placeholder="wiki@company.com" required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="apiToken">API Token</Label>
                    <Input id="apiToken" name="apiToken" type="password" placeholder="••••••••••••••••" required={!confluenceStatus?.configured} />
                  </div>
                </div>
                <Button type="submit" disabled={updateConfluenceMutation.isPending} className="w-full">
                  {updateConfluenceMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                  Save Confluence Configuration
                </Button>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        {/* SLACK CONTENT */}
        <TabsContent value="slack">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Slack Workspace</CardTitle>
                  <CardDescription>Receive real-time notifications and alerts in your engineering channels.</CardDescription>
                </div>
                <Badge variant={slackStatus?.configured ? "default" : "outline"} className={slackStatus?.configured ? "bg-green-100 text-green-800 hover:bg-green-100" : ""}>
                  {slackStatus?.configured ? "Connected" : "Not Configured"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <form className="space-y-4" onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                updateSlackMutation.mutate(Object.fromEntries(formData));
              }}>
                <div className="space-y-2">
                  <Label htmlFor="botToken">Bot User OAuth Token (xoxb-...)</Label>
                  <Input id="botToken" name="botToken" type="password" placeholder="xoxb-your-token" required={!slackStatus?.configured} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="defaultChannel">Default Notification Channel ID</Label>
                  <Input id="defaultChannel" name="defaultChannel" defaultValue={slackStatus?.defaultChannel || ""} placeholder="C0123456789" required />
                  <p className="text-xs text-muted-foreground">Find Channel ID by right-clicking a channel {'>'} View Channel Details.</p>
                </div>
                <div className="flex gap-4">
                  <Button type="submit" disabled={updateSlackMutation.isPending} className="flex-1">
                    {updateSlackMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                    Save Slack Configuration
                  </Button>
                  {slackStatus?.configured && (
                    <Button type="button" variant="outline" onClick={() => testSlackMutation.mutate()} disabled={testSlackMutation.isPending}>
                      Test Notification
                    </Button>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
        {/* PAGERDUTY CONTENT */}
        <TabsContent value="pagerduty">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>PagerDuty Integration</CardTitle>
                  <CardDescription>Automatically trigger incidents and notify on-call engineers for critical errors.</CardDescription>
                </div>
                <Badge variant={pdStatus?.configured ? "default" : "outline"} className={pdStatus?.configured ? "bg-green-100 text-green-800 hover:bg-green-100" : ""}>
                  {pdStatus?.configured ? "Connected" : "Not Configured"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {pdStatus?.configured ? (
                <Alert className="bg-blue-50 border-blue-200">
                  <ShieldCheck className="h-4 w-4 text-blue-600" />
                  <AlertTitle>Active Integration</AlertTitle>
                  <AlertDescription>
                    Events routing key {pdStatus?.hasRoutingKey ? "is configured" : "is missing"}.
                    REST API key {pdStatus?.hasRestApiKey ? "is configured for incident sync" : "is missing for incident sync"}.
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert className="bg-amber-50 border-amber-200 text-amber-800">
                  <Bell className="h-4 w-4" />
                  <AlertTitle>Setup Required</AlertTitle>
                  <AlertDescription>Enter your PagerDuty Integration Key for incident triggering and REST API key for resolved incident sync.</AlertDescription>
                </Alert>
              )}

              <form className="space-y-4 pt-4 border-t" onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                updatePDMutation.mutate({
                  ...Object.fromEntries(formData),
                  isActive: formData.get("enabled") === "on",
                });
              }}>
                <div className="space-y-2">
                  <Label htmlFor="routingKey">Routing Key / Integration Key</Label>
                  <Input 
                    id="routingKey" 
                    name="routingKey" 
                    type="password" 
                    placeholder="Enter your 32-character integration key" 
                    required={!pdStatus?.configured} 
                  />
                  <p className="text-xs text-muted-foreground">
                    Create a "Generic V2 Events API" integration in your PagerDuty service to get this key.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="restApiKey">REST API Key</Label>
                  <Input
                    id="restApiKey"
                    name="restApiKey"
                    type="password"
                    placeholder="Enter a PagerDuty REST API key for incident sync"
                  />
                  <p className="text-xs text-muted-foreground">
                    Required only for importing resolved incident history and notes into training.
                  </p>
                </div>
                
                <div className="flex items-center space-x-2 py-2">
                  <Switch id="enabled" name="enabled" defaultChecked={pdStatus?.enabled ?? true} />
                  <Label htmlFor="enabled">Enable Automatic Incident Creation</Label>
                </div>

                <div className="flex gap-4">
                  <Button type="submit" disabled={updatePDMutation.isPending} className="flex-1">
                    {updatePDMutation.isPending ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                    Save PagerDuty Configuration
                  </Button>
                  {pdStatus?.configured && (
                    <Button 
                      type="button" 
                      variant="outline" 
                      onClick={() => testPDMutation.mutate()} 
                      disabled={testPDMutation.isPending}
                    >
                      <PhoneCall className="h-4 w-4 mr-2" />
                      Test Incident
                    </Button>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
