import { useState, useEffect } from 'react';

interface VersionData {
    version: string;
    releaseDate: string;
    commitHash: string;
    totalCommits: number;
    projectStart: string;
    phases: {
        [key: string]: {
            version: string;
            date: string;
            description: string;
            features: string[];
            commitRange: string;
        };
    },
    upcomingFeatures: string[];
    roadmap: {
        [key: string]: {
            targetDate: string;
            description: string;
            features: string[];
        };
    };
    developmentMilestones: {
        date: string;
        milestone: string;
        description: string;
    }[];
    statistics: {
        totalLines: string;
        testCoverage: string;
        performanceMetrics: {
            [key: string]: string;
        };
    };
    recentChanges: {
        version: string;
        date: string;
        changes: string[];
    }[];
    changelog: {
        [key: string]: {
            date: string;
            type: string;
            title: string;
            description: string;
            changes: {
                type: string;
                description: string;
            }[];
            bugfixes: string[];
            breaking: string[];
            performance: string[];
        };
    };
    upcomingEnhancements: {
        [key: string]: {
            targetDate: string;
            title: string;
            priority: string;
            features: {
                category: string;
                items: string[];
            }[];
            techDebt?: string[];
            milestones?: string[];
        };
    };
    intelligence?: {
        title: string;
        highlights: string[];
        features: string[];
        buildDetails: {
            frontend: string;
            backend: string;
            database: string;
            aiProvider: string;
        };
        aiTuning: {
            ragImplementation: string;
            fallbackLogic: string;
            learningMechanism: string;
        };
    };
}

export function useVersionData() {
    const [versionData, setVersionData] = useState<VersionData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        async function loadVersionData() {
            try {
                setLoading(true);
                // Try to fetch from API endpoint first
                let response = await fetch('/api/version');

                if (!response.ok) {
                    // Fallback to static file
                    response = await fetch('/version-data.json');
                }

                if (!response.ok) {
                    throw new Error('Could not load version data');
                }

                const data = await response.json();
                setVersionData(data);
            } catch (err) {
                console.error('Failed to load version data:', err);
                setError(err instanceof Error ? err.message : 'Unknown error');

                // Fallback to default data
                setVersionData({
                    version: "0.9.8.1",
                    releaseDate: "2026-03-16",
                    commitHash: "b2n4j8y",
                    totalCommits: 184,
                    projectStart: "2025-07-12",
                    phases: {
                        "0.9.8.1": {
                            "version": "0.9.8.1",
                            "date": "2026-03-16",
                            "description": "Phase 18: Causal Graph & GraphRAG Enhancements",
                            "commitRange": "v0.9.8...v0.9.8.1",
                            "features": [
                                "Interactive Causal Knowledge Graph (GraphRAG) with 3D-like organic layout",
                                "Multi-type node enrichment including Logs, Error Patterns, and Service categories",
                                "Dynamic context-aware node labeling for improved readability",
                                "Intelligent relationship highlighting upon node selection",
                                "Interactive node dragging with real-time link path recalculation",
                                "Detailed side panel displaying full causal context, severity, and timestamps",
                                "Automated node/link deduplication algorithm in backend API",
                                "Enhanced visualization legends for Dependency and Knowledge bases",
                                "Agent Swarm activity telemetry integration for real-time feedback"
                            ]
                        }
                    },
                    upcomingFeatures: [
                        "Full offline AI inference support",
                        "Multi-cloud deployment orchestration",
                        "Predictive health monitoring with ML"
                    ],
                    roadmap: {
                        "0.9.9": {
                            targetDate: "2026-04-01",
                            description: "Advanced Analytics & Reporting",
                            features: ["Custom report builder", "Extended export formats", "Team collaboration tools"]
                        },
                        "1.0.0": {
                            targetDate: "2026-06-15",
                            description: "Enterprise Production Release",
                            features: [
                                "Enterprise SSO (SAML/OIDC)",
                                "Advanced Audit Logging",
                                "Multi-tenant data isolation",
                                "High-availability clustering"
                            ]
                        }
                    },
                    developmentMilestones: [
                        {
                            date: "2025-07-12",
                            milestone: "Project Genesis & Initial AI Foundation",
                            description: "Initial project structure, AI/ML foundation, and basic authentication system established"
                        },
                        {
                            date: "2025-10-22",
                            milestone: "Enhanced UX & Comprehensive Versioning",
                            description: "Searchable UI components and Git-based comprehensive version tracking system"
                        },
                        {
                            date: "2026-02-12",
                            milestone: "Major AI Upgrade",
                            description: "Integration of Local LLM for robust fallback analysis"
                        },
                        {
                            date: "2026-03-16",
                            milestone: "GraphRAG Evolution",
                            description: "Transition from static grid to interactive 3D causal knowledge graph"
                        }
                    ],
                    statistics: {
                        totalLines: "~18,500+",
                        testCoverage: "86%+",
                        performanceMetrics: {
                            fileUpload: "< 2 seconds for 10MB files",
                            errorAnalysis: "< 30 seconds typical analysis",
                            dashboardLoad: "< 1 second initial load",
                            searchResponse: "< 500ms search response",
                            jiraTicket: "< 2 seconds",
                            aiAnalysis: "< 10 seconds with Local LLM",
                            graphRendering: "< 200ms for 100+ nodes"
                        }
                    },
                    recentChanges: [
                        {
                            version: "0.9.8.1",
                            date: "2026-03-16",
                            changes: [
                                "Implemented Interactive Causal Knowledge Graph (GraphRAG)",
                                "Added 3D-like organic radial layout",
                                "Enriched graph with Log, Pattern, and Service nodes",
                                "Fixed UI overlaps in Analysis Details popup",
                                "Optimized graph data retrieval and deduplication"
                            ]
                        },
                        {
                            version: "0.9.8",
                            date: "2026-02-12",
                            changes: [
                                "Integrated Local LLM for robust fallback analysis",
                                "Enhanced error analysis with local inference engine",
                                "System-wide consistency improvements"
                            ]
                        },
                        {
                            version: "0.9.7",
                            date: "2026-02-11",
                            changes: [
                                "Fixed Realtime AI Analysis pipeline",
                                "Resolved notification synchronization issues",
                                "Corrected Jira ticket creation severity mapping",
                                "Integrated LogWatcher for automatic error detection",
                                "Added Upload Files navigation to Sidebar"
                            ]
                        },
                        {
                            version: "0.9.1",
                            date: "2025-10-22",
                            changes: [
                                "Implemented searchable store and kiosk dropdowns",
                                "Added comprehensive versioning system",
                                "Enhanced upload page UX"
                            ]
                        }
                    ],
                    changelog: {},
                    upcomingEnhancements: {},
                    intelligence: {
                        title: "Intelligence Architecture",
                        highlights: [
                            "Real-time Error Intelligence (LogWatcher)",
                            "95% Confidence RAG-driven Resolution Suggestions",
                            "Self-learning pattern recognition engine",
                            "Enterprise-grade anomaly detection",
                            "Local-First Pattern Matching (Deterministic)",
                            "Dynamic Confidence-Based LLM Fallback (Threshold: 60%)",
                            "Offline-capable Similarity Engine"
                        ],
                        features: [
                            "Multi-Provider AI Orchestration with priority failover",
                            "Vector Similarity Search (384-dimension embeddings)",
                            "Regex-based historical pattern matching",
                            "Real-time Analytics Pipeline with 10s latency",
                            "Intelligent Ticket Priority & Category Mapping",
                            "BAAI/bge-base-en-v1.5: Optimized for technical log semantics",
                            "FAISS-driven Vector Search: Sub-millisecond retrieval (384-dim)",
                            "High-Precision Regex Pattern Matcher: 100% deterministic",
                            "Active Feedback Loop: Continuous local model refinement",
                            "Zero-Latency Response: Local-first inference pipeline"
                        ],
                        buildDetails: {
                            frontend: "React 18, TypeScript, Tailwind CSS, Lucide Icons",
                            backend: "Node.js (Express) + Python (FAISS Service)",
                            database: "PostgreSQL (Primary) + FAISS (Local Vector Base), Vector Database (Similarity Index)",
                            aiProvider: "Internal BGE-v1.5 RAG → Specialized LLM (Secondary Fallback), Priority-based failover (Primary → Secondary → Tertiary → Fallback)"
                        },
                        aiTuning: {
                            ragImplementation: "Local semantic lookup on 384-dimension high-density vectors ensures data privacy and high performance for localized POS patterns.",
                            fallbackLogic: "LLMs are strictly used as a secondary intelligence layer, triggered only when local pattern confidence falls below the 60% system threshold.",
                            learningMechanism: "Autonomous refinement of local patterns based on resolution success metrics and user classification feedback."
                        }
                    }
                });
            } finally {
                setLoading(false);
            }
        }

        loadVersionData();
    }, []);

    return { versionData, loading, error };
}