/**
 * Simulation Connectors for Corporate Tools
 * Provides mocked interactions with Jira, Confluence, and Slack
 */

export interface ToolActionResponse {
  success: boolean;
  message: string;
  data?: any;
}

export class JiraSimulator {
  async searchTickets(query: string): Promise<ToolActionResponse> {
    console.log(`[Jira] Searching for tickets: ${query}`);
    // Simulate finding similar historical tickets
    return {
      success: true,
      message: "Found 2 related Jira tickets",
      data: [
        { id: "STACK-1024", title: "Payment gateway timeout in Store-12", status: "Closed", resolution: "Fixed by increasing timeout" },
        { id: "STACK-855", title: "Recurring connection reset on Kiosk devices", status: "In Progress" }
      ]
    };
  }

  async createTicket(details: any): Promise<ToolActionResponse> {
    console.log(`[Jira] Creating ticket: ${details.title}`);
    return {
      success: true,
      message: "Jira ticket created successfully",
      data: { id: `STACK-${Math.floor(Math.random() * 1000 + 1000)}` }
    };
  }
}

export class ConfluenceSimulator {
  async searchRunbooks(errorType: string): Promise<ToolActionResponse> {
    console.log(`[Confluence] Searching runbooks for: ${errorType}`);
    return {
      success: true,
      message: "Found relevant runbook in 'Network Troubleshooting Guide'",
      data: {
        title: "Standard Operating Procedure: Payment Gateway Failures",
        url: "/wiki/spaces/SOP/pages/1029384",
        steps: ["Check firewall logs", "Verify service tokens", "Restart proxy-gateway"]
      }
    };
  }
}

export class SlackSimulator {
  async notifyChannel(channel: string, message: string): Promise<ToolActionResponse> {
    console.log(`[Slack] Sending notification to #${channel}: ${message}`);
    return {
      success: true,
      message: "Notification sent to Slack channel"
    };
  }
}

export const jiraSimulator = new JiraSimulator();
export const confluenceSimulator = new ConfluenceSimulator();
export const slackSimulator = new SlackSimulator();
